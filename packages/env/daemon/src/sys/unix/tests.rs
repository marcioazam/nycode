// Tests of the Unix system layer: process groups and sessions killed whole, and the home directory fallback.

use super::*;
use std::io::Read;
use std::time::{Duration, Instant};

// A kill after the program was reaped finds its group gone, and the pid may already name another process.
#[test]
fn kill_tree_never_kills_a_process_that_leads_no_group() {
    let mut other = Command::new("sleep").arg("30").spawn().unwrap();
    kill_tree(other.id());
    std::thread::sleep(Duration::from_millis(100));
    let alive = other.try_wait().unwrap().is_none();
    let _ = other.kill();
    let _ = other.wait();
    assert!(
        alive,
        "kill_tree killed a process outside the group it names"
    );
}

#[test]
fn ending_a_group_kills_what_the_program_left_running() {
    // A wrapper that starts a background process in its group, prints its pid and exits, as `npx` can.
    let mut command = Command::new("/bin/sh");
    command.stdout(Stdio::piped());
    let script = "sleep 30 </dev/null >/dev/null 2>&1 & echo $!";
    configure(
        &mut command,
        &["-c".to_string(), script.to_string()],
        &Map::new(),
        true,
    );
    let mut child = command.spawn().unwrap();
    let group = group(&child).unwrap();
    let mut stdout = String::new();
    child
        .stdout
        .take()
        .unwrap()
        .read_to_string(&mut stdout)
        .unwrap();
    let sleeper: i32 = stdout.trim().parse().unwrap();
    group.wait_for_exit(&mut child).unwrap();
    group.end();
    assert!(child.wait().unwrap().success());
    // The killed sleeper is an orphan; it is gone once init has reaped it.
    let deadline = Instant::now() + Duration::from_secs(5);
    // SAFETY: signal 0 only checks that the process exists.
    while unsafe { libc::kill(sleeper, 0) } == 0 && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    // SAFETY: as above.
    assert_ne!(unsafe { libc::kill(sleeper, 0) }, 0);
}

#[test]
fn home_falls_back_to_passwd_when_home_env_is_unset() {
    if std::env::var_os("NYCODE_ENV_HOME_PROBE").is_some() {
        println!("HOME_RESULT={}", home());
        return;
    }
    let exe = std::env::current_exe().unwrap();
    let probe = |configure_env: &dyn Fn(&mut Command)| -> String {
        let mut command = Command::new(&exe);
        command
            .args([
                "--exact",
                "sys::unix::tests::home_falls_back_to_passwd_when_home_env_is_unset",
                "--nocapture",
            ])
            .env("NYCODE_ENV_HOME_PROBE", "1");
        configure_env(&mut command);
        let output = command.output().unwrap();
        assert!(output.status.success());
        let stdout = String::from_utf8_lossy(&output.stdout);
        stdout
            .lines()
            .find_map(|line| line.strip_prefix("HOME_RESULT="))
            .expect("probe should print HOME_RESULT")
            .to_string()
    };

    let expected_passwd_home = passwd_home().expect("effective user should have a passwd entry");
    assert!(!expected_passwd_home.is_empty());
    assert!(expected_passwd_home.starts_with('/'));

    let unset = probe(&|cmd| {
        cmd.env_remove("HOME");
    });
    assert_eq!(unset, expected_passwd_home);

    let custom = probe(&|cmd| {
        cmd.env("HOME", "/custom/dir");
    });
    assert_eq!(custom, "/custom/dir");

    let empty = probe(&|cmd| {
        cmd.env("HOME", "");
    });
    assert_eq!(empty, "");
}

#[test]
fn killing_a_session_kills_its_jobs_in_groups_of_their_own() {
    // A shell with job control, as a terminal's is: its background job gets a process group of its own (bash: a
    // POSIX `sh` may not do job control without a terminal).
    let mut command = Command::new("bash");
    command.stdout(Stdio::piped());
    let script = "set -m; sleep 30 </dev/null >/dev/null 2>&1 & echo $!; wait";
    configure(
        &mut command,
        &["-c".to_string(), script.to_string()],
        &Map::new(),
        true,
    );
    let mut child = command.spawn().unwrap();
    let mut line = Vec::new();
    let mut stdout = child.stdout.take().unwrap();
    let mut byte = [0u8; 1];
    while stdout.read(&mut byte).unwrap() == 1 && byte[0] != b'\n' {
        line.push(byte[0]);
    }
    let job: i32 = String::from_utf8(line).unwrap().trim().parse().unwrap();
    // SAFETY: plain process queries.
    assert_ne!(
        unsafe { libc::getpgid(job) },
        child.id() as i32,
        "the job has a group of its own"
    );
    kill_tree(child.id());
    let _ = child.wait();
    let deadline = Instant::now() + Duration::from_secs(5);
    // SAFETY: signal 0 only checks that the process exists.
    while unsafe { libc::kill(job, 0) } == 0 && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    // SAFETY: as above.
    assert_ne!(
        unsafe { libc::kill(job, 0) },
        0,
        "the job ended with its session"
    );
}
