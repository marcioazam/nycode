//! Pipes to a child on Windows: overlapped reads and writes that a stop flag can interrupt.

use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::sync::atomic::{AtomicBool, Ordering};
use windows_sys::Win32::Foundation::{
    ERROR_IO_PENDING, FALSE, HANDLE, TRUE, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows_sys::Win32::Storage::FileSystem::{ReadFile, WriteFile};
use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
use windows_sys::Win32::System::Pipes::PeekNamedPipe;
use windows_sys::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
use windows_sys::core::BOOL;

/// The daemon's end of a child pipe. The standard library opens it for overlapped I/O, so a blocked read or write can only
/// be cancelled with `CancelIoEx`, not `CancelSynchronousIo`; readers and writers issue their own overlapped operations
/// and wait for them 100 ms at a time instead, like the Unix side's `poll`.
pub trait Pipe: AsRawHandle {}
impl<T: AsRawHandle> Pipe for T {}

/// The writing end, as `Pipe`.
pub trait WritePipe: AsRawHandle {}
impl<T: AsRawHandle> WritePipe for T {}

/// How long one wait for an overlapped operation lasts before `stop` is looked at again.
const STOP_POLL_MS: u32 = 100;

/// Overlapped operations on one pipe handle, each completed or cancelled by the thread that started it, so nothing is
/// left pending on a buffer that goes away.
struct Overlapped {
    handle: HANDLE,
    event: OwnedHandle,
}

impl Overlapped {
    fn new(pipe: &impl AsRawHandle) -> io::Result<Overlapped> {
        // SAFETY: a manual-reset, unnamed event; ReadFile and WriteFile reset it when they start.
        let event = unsafe { CreateEventW(std::ptr::null(), TRUE, FALSE, std::ptr::null()) };
        if event.is_null() {
            return Err(io::Error::last_os_error());
        }
        Ok(Overlapped {
            handle: pipe.as_raw_handle() as HANDLE,
            // SAFETY: the event created above, owned from here on.
            event: unsafe { OwnedHandle::from_raw_handle(event as _) },
        })
    }

    /// Run one operation `start` begins with the `OVERLAPPED` it is given; the bytes it transferred, or `None` once
    /// `stop` was set while it waited, after cancelling it.
    fn run(
        &self,
        stop: &AtomicBool,
        start: impl FnOnce(*mut OVERLAPPED) -> BOOL,
    ) -> io::Result<Option<u32>> {
        // SAFETY: a zeroed OVERLAPPED is valid; only its event is set.
        let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
        overlapped.hEvent = self.event.as_raw_handle() as HANDLE;
        if start(&mut overlapped) == FALSE {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(ERROR_IO_PENDING as i32) {
                return Err(error);
            }
        }
        loop {
            // SAFETY: the event outlives the wait.
            let waited = unsafe { WaitForSingleObject(overlapped.hEvent, STOP_POLL_MS) };
            if waited == WAIT_OBJECT_0 {
                return self.result(&overlapped, FALSE).map(Some);
            }
            if waited == WAIT_TIMEOUT && !stop.load(Ordering::SeqCst) {
                continue;
            }
            let failure = (waited != WAIT_TIMEOUT).then(io::Error::last_os_error);
            // SAFETY: cancels only this operation, then waits for it to finish before `overlapped` and the caller's
            // buffer go away.
            unsafe { CancelIoEx(self.handle, &overlapped) };
            let _ = self.result(&overlapped, TRUE);
            return failure.map_or(Ok(None), Err);
        }
    }

    fn result(&self, overlapped: &OVERLAPPED, wait: BOOL) -> io::Result<u32> {
        let mut transferred = 0u32;
        // SAFETY: the OVERLAPPED of an operation started on this handle.
        if unsafe { GetOverlappedResult(self.handle, overlapped, &mut transferred, wait) } == FALSE
        {
            return Err(io::Error::last_os_error());
        }
        Ok(transferred)
    }
}

/// Read `pipe` until it ends, `on_data` returns false, or `stop` is set (looked at every 100 ms, also while no output
/// arrives); the pipe closes when this returns.
/// With `drain` set (looked at the same time) it reads what the pipe holds, at most `DRAIN_LIMIT` bytes, and returns
/// without waiting for more, also while a descendant holds the write end open.
// nycode: K25 the `drain` parameter
pub fn read_pipe(
    pipe: impl Pipe,
    stop: &AtomicBool,
    drain: &AtomicBool,
    mut on_data: impl FnMut(&[u8]) -> bool,
) {
    let Ok(io) = Overlapped::new(&pipe) else {
        return;
    };
    let mut buffer = vec![0u8; 64 * 1024];
    while !stop.load(Ordering::SeqCst) {
        // nycode: K25
        if drain.load(Ordering::SeqCst) {
            return drain_pipe(&io, &mut buffer, &mut on_data);
        }
        let read = io.run(stop, |overlapped| {
            // SAFETY: the buffer outlives the operation, which `run` completes or cancels before returning.
            unsafe {
                ReadFile(
                    io.handle,
                    buffer.as_mut_ptr(),
                    buffer.len() as u32,
                    std::ptr::null_mut(),
                    overlapped,
                )
            }
        });
        // A broken pipe (every writer closed) is the end, as for the standard library's reads.
        match read {
            Ok(Some(read)) if read > 0 => {
                if !on_data(&buffer[..read as usize]) {
                    return;
                }
            }
            _ => return,
        }
    }
}

// nycode: K25
/// Read what the pipe holds, without waiting: `PeekNamedPipe` says how many bytes are there, and that many
/// are read, until none are left, the pipe ends or `DRAIN_LIMIT` bytes.
fn drain_pipe(io: &Overlapped, buffer: &mut [u8], on_data: &mut impl FnMut(&[u8]) -> bool) {
    let never = AtomicBool::new(false);
    let mut total = 0;
    while total < crate::sys::DRAIN_LIMIT {
        let mut available = 0u32;
        // SAFETY: a valid pipe handle and one valid out pointer; no data is copied or removed.
        let peeked = unsafe {
            PeekNamedPipe(
                io.handle,
                std::ptr::null_mut(),
                0,
                std::ptr::null_mut(),
                &mut available,
                std::ptr::null_mut(),
            )
        };
        if peeked == FALSE || available == 0 {
            return;
        }
        let length = (available as usize).min(buffer.len()) as u32;
        let read = io.run(&never, |overlapped| {
            // SAFETY: the buffer outlives the operation, which `run` completes before returning; the bytes are there.
            unsafe {
                ReadFile(
                    io.handle,
                    buffer.as_mut_ptr(),
                    length,
                    std::ptr::null_mut(),
                    overlapped,
                )
            }
        });
        match read {
            Ok(Some(read)) if read > 0 => {
                total += read as usize;
                if !on_data(&buffer[..read as usize]) {
                    return;
                }
            }
            _ => return,
        }
    }
}

/// Write all of `bytes`, waiting while the program does not read; false once the pipe is closed or `stop` is set
/// (looked at every 100 ms, also while the write waits).
pub fn write_pipe(pipe: &mut impl WritePipe, mut bytes: &[u8], stop: &AtomicBool) -> bool {
    let Ok(io) = Overlapped::new(pipe) else {
        return false;
    };
    while !bytes.is_empty() {
        if stop.load(Ordering::SeqCst) {
            return false;
        }
        let length = bytes.len().min(u32::MAX as usize) as u32;
        let written = io.run(stop, |overlapped| {
            // SAFETY: `bytes` outlives the operation, which `run` completes or cancels before returning.
            unsafe {
                WriteFile(
                    io.handle,
                    bytes.as_ptr(),
                    length,
                    std::ptr::null_mut(),
                    overlapped,
                )
            }
        });
        match written {
            Ok(Some(written)) if written > 0 => bytes = &bytes[written as usize..],
            _ => return false,
        }
    }
    true
}
