//! Programs on Windows, following libuv's `src/win/process.c` and Node's `child_process`: finding the program and the
//! shell, the command line and environment, and the job objects that end what a program started.

use crate::errors::Failure;
use crate::sys::{CommandTransport, SHELL_COMMAND_ENV_VAR, ShellConfig, path_exists};
use serde_json::{Map, Value};
use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::OnceLock;
use windows_sys::Win32::Foundation::{FALSE, HANDLE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_BREAKAWAY_OK,
    JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JobObjectExtendedLimitInformation, SetInformationJobObject, TerminateJobObject,
};
use windows_sys::Win32::System::Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED};

#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtResumeProcess(process_handle: HANDLE) -> i32;
}

/// libuv's `search_path` for an argv command: a name with a directory is tried as given, otherwise the working
/// directory and then each `PATH` entry; a name without an extension also tries `.com` and `.exe`. Node refuses
/// batch files without a shell.
pub fn resolve_program(
    program: &str,
    cwd: &str,
    env: &Map<String, Value>,
) -> Result<String, Failure> {
    let not_found = || Failure::new("spawn_error", format!("spawn {program} ENOENT"));
    let has_extension = Path::new(program).extension().is_some();
    let candidates = |base: &Path| -> Vec<std::path::PathBuf> {
        let mut names = Vec::new();
        if has_extension {
            names.push(base.to_path_buf());
        }
        for extension in ["com", "exe"] {
            let mut name = base.as_os_str().to_owned();
            name.push(".");
            name.push(extension);
            names.push(name.into());
        }
        names
    };
    let found = if program.contains(['\\', '/', ':']) {
        candidates(&Path::new(cwd).join(program))
            .into_iter()
            .find(|path| path.is_file())
    } else {
        let path_variable = env
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case("PATH"))
            .and_then(|(_, value)| value.as_str().map(str::to_string))
            .or_else(|| std::env::var("PATH").ok())
            .unwrap_or_default();
        std::iter::once(std::path::PathBuf::from(cwd))
            .chain(std::env::split_paths(&path_variable))
            .flat_map(|directory| candidates(&directory.join(program)))
            .find(|path| path.is_file())
    };
    let found = found.ok_or_else(not_found)?;
    let lower = found.to_string_lossy().to_lowercase();
    if lower.ends_with(".bat") || lower.ends_with(".cmd") {
        return Err(Failure::new(
            "spawn_error",
            format!("spawn {program} EINVAL"),
        ));
    }
    Ok(found.to_string_lossy().into_owned())
}

/// Node's `isLegacyWslBashPath`: `^[a-z]:\\windows\\(system32|sysnative)\\bash\.exe$`, case-insensitive.
fn is_legacy_wsl_bash(path: &str) -> bool {
    let normalized = path.replace('/', "\\").to_lowercase();
    let mut characters = normalized.chars();
    characters
        .next()
        .is_some_and(|drive| drive.is_ascii_lowercase())
        && matches!(
            characters.as_str(),
            ":\\windows\\system32\\bash.exe" | ":\\windows\\sysnative\\bash.exe"
        )
}

/// Node's `getBashShellConfig` on Windows. Bash builds for Windows (Git Bash, MSYS2, Cygwin) parse their command line
/// with the Cygwin runtime, which silently cuts quoted arguments after about 8 KB and splits unquoted ones at newlines
/// (#12704), so `bash -c <command>` can run only part of a command. The command goes in an environment variable
/// instead, which arrives whole or not at all. Other shells keep argv.
fn bash_config(program: &str) -> ShellConfig {
    let (args, transport) = if is_legacy_wsl_bash(program) {
        (vec!["-s".into()], CommandTransport::Stdin)
    } else if is_windows_bash(program) {
        (
            vec!["-c".into(), env_command_runner()],
            CommandTransport::Env,
        )
    } else {
        (vec!["-c".into()], CommandTransport::Argv)
    };
    ShellConfig {
        program: program.into(),
        args,
        transport,
    }
}

/// Node's `WINDOWS_ENV_COMMAND_RUNNER`: drops the variable before the command runs, so child processes do not inherit
/// it, and fails if it is missing. The `unset` shares the command's first line, so `$LINENO` and error line numbers
/// match `bash -c`; `--` keeps a command that starts with `-` from being read as an option of `eval`.
fn env_command_runner() -> String {
    let name = SHELL_COMMAND_ENV_VAR;
    format!(
        ": \"${{{name}?nycode: the command was not passed in {name}}}\"; eval -- \"unset {name}; ${name}\""
    )
}

/// Node's `isWindowsBashPath`: `bash.exe` or `bash`, not under a `WindowsApps` directory, whose launchers start WSL,
/// which does not receive Windows environment variables.
fn is_windows_bash(path: &str) -> bool {
    let normalized = path.replace('/', "\\").to_lowercase();
    let mut segments: Vec<&str> = normalized.split('\\').collect();
    let name = segments.pop();
    matches!(name, Some("bash.exe" | "bash")) && !segments.contains(&"windowsapps")
}

fn where_bash() -> Option<String> {
    let output = Command::new("where")
        .arg("bash.exe")
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let first = String::from_utf8_lossy(&output.stdout)
        .trim()
        .lines()
        .next()?
        .trim()
        .to_string();
    path_exists(&first).then_some(first)
}

/// Node's shell resolution on Windows: a configured shell, Git Bash, `where bash.exe`, or `shell_unavailable`.
pub fn shell_config(shell_path: Option<&str>) -> Result<ShellConfig, Failure> {
    if let Some(configured) = shell_path {
        if path_exists(configured) {
            return Ok(bash_config(configured));
        }
        return Err(Failure::new(
            "shell_unavailable",
            format!("Custom shell path not found: {configured}"),
        ));
    }
    let mut candidates = Vec::new();
    for variable in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Ok(directory) = std::env::var(variable) {
            candidates.push(format!("{directory}\\Git\\bin\\bash.exe"));
        }
    }
    if let Some(found) = candidates.iter().find(|candidate| path_exists(candidate)) {
        return Ok(bash_config(found));
    }
    if let Some(found) = where_bash() {
        return Ok(bash_config(&found));
    }
    let searched: String = candidates
        .iter()
        .map(|candidate| format!("  {candidate}\n"))
        .collect();
    Err(Failure::new(
        "shell_unavailable",
        format!(
            "No bash shell found. Options:\n  1. Install Git for Windows: https://git-scm.com/download/win\n  2. Add your bash to PATH (Cygwin, MSYS2, etc.)\n  3. Configure an explicit shellPath\n\nSearched Git Bash in:\n{}",
            searched.trim_end()
        ),
    ))
}

/// libuv's `quote_cmd_arg`: how one argument is written into the command line the child splits again.
pub fn quote_argument(argument: &str) -> String {
    if argument.is_empty() {
        return "\"\"".into();
    }
    if !argument.contains([' ', '\t', '"']) {
        return argument.into();
    }
    if !argument.contains(['"', '\\']) {
        return format!("\"{argument}\"");
    }
    // Walk backwards: backslashes before a quote (or the closing quote) are doubled, and quotes are escaped.
    let mut reversed = Vec::new();
    let mut quote_hit = true;
    for character in argument.chars().rev() {
        reversed.push(character);
        if quote_hit && character == '\\' {
            reversed.push('\\');
        } else if character == '"' {
            quote_hit = true;
            reversed.push('\\');
        } else {
            quote_hit = false;
        }
    }
    let mut quoted = String::from("\"");
    quoted.extend(reversed.into_iter().rev());
    quoted.push('"');
    quoted
}

/// Variables libuv copies from the parent into every child environment that lacks them.
const REQUIRED_VARIABLES: [&str; 11] = [
    "HOMEDRIVE",
    "HOMEPATH",
    "LOGONSERVER",
    "PATH",
    "SYSTEMDRIVE",
    "SYSTEMROOT",
    "TEMP",
    "USERDOMAIN",
    "USERNAME",
    "USERPROFILE",
    "WINDIR",
];

/// The child environment as Node builds it on Windows: the variables in object order, sorted by UTF-16 code units,
/// keeping the first of names that differ only in case; then libuv adds required variables the result lacks.
fn child_environment(env: &Map<String, Value>, inherit_env: bool) -> Vec<(String, String)> {
    let mut entries: Vec<(String, String)> = Vec::new();
    let mut set =
        |key: String, value: String| match entries.iter_mut().find(|(name, _)| *name == key) {
            Some(entry) => entry.1 = value,
            None => entries.push((key, value)),
        };
    if inherit_env {
        for (key, value) in std::env::vars_os() {
            set(
                key.to_string_lossy().into_owned(),
                value.to_string_lossy().into_owned(),
            );
        }
    }
    for (key, value) in env {
        if let Some(value) = value.as_str() {
            set(key.clone(), value.to_string());
        }
    }
    entries.sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
    let mut seen = std::collections::HashSet::new();
    entries.retain(|(name, _)| seen.insert(name.to_uppercase()));
    for required in REQUIRED_VARIABLES {
        if !entries
            .iter()
            .any(|(name, _)| name.eq_ignore_ascii_case(required))
            && let Ok(value) = std::env::var(required)
        {
            entries.push((required.to_string(), value));
        }
    }
    entries
}

/// Arguments quoted as libuv quotes them, Node's environment, and a hidden console.
pub fn configure(
    command: &mut Command,
    args: &[String],
    env: &Map<String, Value>,
    inherit_env: bool,
) {
    for argument in args {
        command.raw_arg(quote_argument(argument));
    }
    command.env_clear();
    for (key, value) in child_environment(env, inherit_env) {
        command.env(key, value);
    }
    // Start suspended so `after_spawn` and `group` assign Job Objects before the child can spawn descendants.
    command.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
}

/// libuv puts every child it starts into one job that ends its processes when the daemon exits.
fn job() -> Option<isize> {
    static JOB: OnceLock<Option<isize>> = OnceLock::new();
    *JOB.get_or_init(|| {
        // SAFETY: plain Win32 calls with a zeroed, correctly sized information struct.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            let mut information: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            information.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_BREAKAWAY_OK
                | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK
                | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION
                | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                (&information as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            Some(job as isize)
        }
    })
}

pub fn after_spawn(child: &Child) {
    if let Some(job) = job() {
        // SAFETY: both handles are valid for the duration of the call.
        unsafe {
            AssignProcessToJobObject(job as _, child.as_raw_handle() as _);
        }
    }
}

/// Resume the initial thread after Job Object assignment completes.
pub fn resume(child: &Child) -> io::Result<()> {
    // SAFETY: `child` owns a valid process handle created with `CREATE_SUSPENDED`.
    let status = unsafe { NtResumeProcess(child.as_raw_handle() as _) };
    if status < 0 {
        return Err(io::Error::other(format!(
            "NtResumeProcess failed: {status:#x}"
        )));
    }
    Ok(())
}

/// Nothing to do: the daemon cannot catch `TerminateProcess`. When it ends, the job object kills each command's own
/// process; processes those start leave the job (silent breakaway, as in libuv) and keep running.
pub fn on_exit_signal(_on_signal: impl FnOnce(i32) + Send + 'static) {}

/// Node's `killProcessTree` on Windows: `taskkill /F /T`, not waited for.
pub fn kill_tree(pid: u32) {
    let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    let _ = Command::new(format!("{system_root}\\System32\\taskkill.exe"))
        .args(["/F", "/T", "/PID", &pid.to_string()])
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
}

/// The job object of a `process` program: what is left in it is killed once the program exits, and when the daemon
/// ends (the job is closed with it). It is nested in the daemon's job.
pub struct Group {
    job: OwnedHandle,
}

/// Put a program just started into a job object of its own. `configure` starts it suspended and the caller resumes it
/// only after this assignment, so every child it starts is in the job.
pub fn group(child: &Child) -> io::Result<Group> {
    // SAFETY: plain Win32 calls with a zeroed, correctly sized information struct; the job handle is owned from here.
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = OwnedHandle::from_raw_handle(job as _);
        let mut information: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        // No breakaway: a child started after the assignment stays in this job, even if the daemon's job allows
        // breakaway.
        information.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job.as_raw_handle() as _,
            JobObjectExtendedLimitInformation,
            (&information as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) == FALSE
            || AssignProcessToJobObject(job.as_raw_handle() as _, child.as_raw_handle() as _)
                == FALSE
        {
            return Err(io::Error::last_os_error());
        }
        Ok(Group { job })
    }
}

impl Group {
    /// Wait until the program has exited; the child's open handle keeps its pid from naming another process.
    pub fn wait_for_exit(&self, child: &mut Child) -> io::Result<()> {
        child.wait().map(drop)
    }

    /// Kill what is left in the job, the program too if it still runs.
    pub fn end(&self) {
        // SAFETY: the job handle is valid while `self` lives.
        unsafe {
            TerminateJobObject(self.job.as_raw_handle() as _, 1);
        }
    }
}

/// Exit codes are unsigned 32-bit values on Windows (an access violation is 3221225477).
pub fn exit_code(status: ExitStatus) -> i64 {
    i64::from(status.code().unwrap_or(1) as u32)
}

#[cfg(test)]
mod tests {
    use super::{CommandTransport, bash_config, quote_argument};

    // #12704: the Cygwin runtime of Windows bash cuts quoted arguments after about 8 KB.
    #[test]
    fn passes_commands_to_windows_bash_in_an_environment_variable() {
        let transport = |path: &str| bash_config(path).transport;
        for path in [
            "C:\\Program Files\\Git\\bin\\bash.exe",
            "C:/msys64/usr/bin/BASH.EXE",
            "D:\\cygwin64\\bin\\bash",
        ] {
            assert!(matches!(transport(path), CommandTransport::Env), "{path}");
        }
        for path in [
            "C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\bash.exe",
            "C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\CanonicalGroupLimited.Ubuntu_79rhkp1fndgsc\\bash.exe",
            "C:\\Program Files\\Git\\usr\\bin\\dash.exe",
        ] {
            assert!(matches!(transport(path), CommandTransport::Argv), "{path}");
        }
        assert!(matches!(
            transport("C:\\Windows\\System32\\bash.exe"),
            CommandTransport::Stdin
        ));
        assert_eq!(
            bash_config("C:\\Program Files\\Git\\bin\\bash.exe").args,
            [
                "-c",
                ": \"${NYCODE_BASH_COMMAND?nycode: the command was not passed in NYCODE_BASH_COMMAND}\"; eval -- \"unset NYCODE_BASH_COMMAND; $NYCODE_BASH_COMMAND\""
            ]
        );
    }

    #[test]
    fn quotes_arguments_like_libuv() {
        assert_eq!(quote_argument(""), "\"\"");
        assert_eq!(quote_argument("plain"), "plain");
        assert_eq!(quote_argument("a b"), "\"a b\"");
        assert_eq!(quote_argument("*.txt"), "*.txt");
        assert_eq!(quote_argument("say \"hi\""), "\"say \\\"hi\\\"\"");
        assert_eq!(
            quote_argument("C:\\dir with space\\"),
            "\"C:\\dir with space\\\\\""
        );
        assert_eq!(quote_argument("a\\\\b c"), "\"a\\\\b c\"");
    }
}
