// nycode: K25. Tests of `drain_pipe`: it returns what a pipe holds, and stops at its limit, while a writer keeps it open.

use super::*;
use std::fs::File;
use std::io::Write;
use std::os::fd::FromRawFd;
use std::time::{Duration, Instant};

fn pipe() -> (File, File) {
    let mut fds = [0; 2];
    // SAFETY: two descriptors, each owned by one File from here on.
    unsafe {
        assert_eq!(libc::pipe(fds.as_mut_ptr()), 0);
        (File::from_raw_fd(fds[0]), File::from_raw_fd(fds[1]))
    }
}

#[test]
fn drain_returns_what_the_pipe_holds_while_a_writer_keeps_it_open() {
    let (reader, mut writer) = pipe();
    // At most PIPE_BUF bytes, which every pipe holds: this thread writes before anyone reads, and Linux gives a
    // new pipe only two pages once the user's pipes pass pipe-user-pages-soft (pipe(7)); more would block here.
    writer.write_all(&[7u8; libc::PIPE_BUF]).unwrap();
    let (stop, drain) = (AtomicBool::new(false), AtomicBool::new(true));
    let started = Instant::now();
    let mut total = 0;
    read_pipe(reader, &stop, &drain, |bytes| {
        total += bytes.len();
        true
    });
    assert_eq!(total, libc::PIPE_BUF);
    assert!(
        started.elapsed() < Duration::from_millis(500),
        "returns without waiting for the writer"
    );
    drop(writer);
}

#[test]
fn drain_stops_at_the_limit_while_a_writer_keeps_writing() {
    struct Endless;
    impl io::Read for Endless {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            buffer.fill(1);
            Ok(buffer.len())
        }
    }
    let mut buffer = vec![0u8; 64 * 1024];
    let mut total = 0;
    drain_pipe(&mut Endless, &mut buffer, &mut |bytes| {
        total += bytes.len();
        true
    });
    assert!(total >= crate::sys::DRAIN_LIMIT && total < crate::sys::DRAIN_LIMIT + buffer.len());
}
