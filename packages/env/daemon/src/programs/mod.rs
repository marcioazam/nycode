//! Programs the daemon runs for the client: `exec` commands, `process` programs and `pty` terminals, and the output
//! window that paces what they print.

pub mod exec;
pub mod process;
pub mod pty;
pub mod window;
