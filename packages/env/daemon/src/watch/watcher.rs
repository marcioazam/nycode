//! The state of one `watch` request: its targets, the last snapshot, and how changes are reported.

use super::change_event;
use super::mode::Mode;
use super::native::Installed;
use super::scan::ScanError;
use super::snapshot::{Snapshot, Target, is_within};
use crate::frame::{EVENT, Frame};
use crate::output::Output;
use crate::programs::exec::Control;
use notify::{Event, RecommendedWatcher};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::Ordering;
use std::sync::mpsc::Sender;
use std::time::{Duration, Instant};

/// macOS: FSEvents streams go live after `watch` returns; a rescan this long after installing watchers catches changes
/// made in between.
const FSEVENTS_SETTLE: Duration = Duration::from_millis(500);

pub(super) struct FileWatcher<'a> {
    pub(super) id: u32,
    pub(super) output: &'a Output,
    pub(super) control: &'a Control,
    pub(super) targets: Vec<Target>,
    pub(super) mode: Mode,
    pub(super) poll_interval: Duration,
    pub(super) max_directories: usize,
    pub(super) snapshot: Snapshot,
    pub(super) native: Option<RecommendedWatcher>,
    pub(super) events_sender: Sender<notify::Result<Event>>,
    pub(super) installed: HashMap<String, Installed>,
    pub(super) events: HashSet<String>,
    pub(super) settle_at: Option<Instant>,
}

impl FileWatcher<'_> {
    pub(super) fn send(&self, json: Value) {
        self.output.control(Frame::new(EVENT, self.id, json));
    }

    pub(super) fn cancelled(&self) -> bool {
        self.control.aborted.load(Ordering::SeqCst)
    }

    /// An ancestor that changed identity moved every target below it; report those targets.
    pub(super) fn reported(&self, path: &str) -> String {
        if self
            .targets
            .iter()
            .any(|target| is_within(path, &target.path))
        {
            return path.to_string();
        }
        self.targets
            .iter()
            .find(|target| is_within(&target.path, path))
            .map_or_else(|| path.to_string(), |target| target.path.clone())
    }

    fn diff(&self, previous: &Snapshot, next: &Snapshot) -> Vec<String> {
        let mut changed = Vec::new();
        for (path, entry) in next {
            if previous.get(path) != Some(entry) {
                changed.push(self.reported(path));
            }
        }
        for path in previous.keys() {
            if !next.contains_key(path) {
                changed.push(self.reported(path));
            }
        }
        changed
    }

    /// Rescan, report differences, and install watchers for new directories, rescanning until none are new.
    pub(super) fn sync(&mut self, mut report: bool) -> Result<HashSet<String>, ScanError> {
        let mut changed = HashSet::new();
        for _ in 0..10 {
            if self.cancelled() {
                break;
            }
            let scan = self.scan()?;
            if report {
                changed.extend(self.diff(&self.snapshot, &scan.snapshot));
            }
            self.snapshot = scan.snapshot;
            if self.mode == Mode::Polling || !self.reconcile(&scan.linked_files) {
                break;
            }
            if cfg!(target_os = "macos") {
                self.settle_at = Some(Instant::now() + FSEVENTS_SETTLE);
            }
            // Something written into a new directory before its watcher existed shows up in the next round.
            report = true;
        }
        Ok(changed)
    }

    /// Rescan and report what changed; an error ends the watcher.
    pub(super) fn flush(&mut self) -> bool {
        let events = std::mem::take(&mut self.events);
        match self.sync(true) {
            Ok(mut changed) => {
                changed.extend(events);
                if !changed.is_empty() && !self.cancelled() {
                    let mut paths: Vec<String> = changed.into_iter().collect();
                    // JavaScript's default sort: by UTF-16 code units.
                    paths.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
                    self.send(change_event(paths));
                }
                true
            }
            Err(error) => {
                let message = error.failure().message;
                self.send(json!({ "kind": "error", "code": error.code(), "message": message }));
                false
            }
        }
    }
}
