//! Runs the system's OpenSSH client.

use std::future::Future;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::OnceCell;
use tokio::time::timeout;

use super::names::HostAlias;
use super::remote::RemoteCommand;
use crate::error::{AppError, AppResult, ErrorCode};
use crate::platform::{self, Invocation, LaunchSpec, Launched, Platform};

/// Enough for the status of the most services a server can have.
const MAX_OUTPUT: u64 = 1024 * 1024;
const CONFIG_FILE: &str = "ssh_config";
/// For questions that ssh answers without connecting.
const LOCAL_LIMIT: Duration = Duration::from_secs(5);

/// Settings for every connection. ssh uses the first value it finds, so these
/// win over the user's config, which is included after them. They are in a file
/// and not on the command line because ssh passes the file on when it starts a
/// second ssh for a jump host, but not its options: a jump host could otherwise
/// be accepted without a known key.
const STRICT_SETTINGS: &str = "\
# Written by the app before it connects. Changes here are lost.
# Your own SSH config is included at the end.
BatchMode yes
NumberOfPasswordPrompts 0
StrictHostKeyChecking yes
UpdateHostKeys no
VerifyHostKeyDNS no
NoHostAuthenticationForLocalhost no
ConnectTimeout 10
ConnectionAttempts 1
ServerAliveInterval 15
ServerAliveCountMax 3
ClearAllForwardings yes
ForwardAgent no
ForwardX11 no
Tunnel no
PermitLocalCommand no
RemoteCommand none
RequestTTY no
ControlMaster no
ControlPath none
LogLevel INFO
";

/// Since OpenSSH 8.7. A "SessionType none" in the user's config would keep the
/// connection open without ever running the command. Older versions refuse to
/// start if they find these.
const STRICT_SETTINGS_8_7: &str = "SessionType default\nForkAfterAuthentication no\n";

pub struct Output {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Debug)]
pub enum RunError {
    TimedOut,
    /// ssh itself could not be started.
    Launch(AppError),
}

/// Runs commands on servers. A trait so that tests need no server.
pub trait Remote: Send + Sync {
    fn run(
        &self,
        host: &HostAlias,
        command: &RemoteCommand<'_>,
        limit: Duration,
    ) -> impl Future<Output = Result<Output, RunError>> + Send;
    /// The user name that ssh would log in with.
    fn user(&self, host: &HostAlias) -> impl Future<Output = Option<String>> + Send;
}

pub struct Ssh {
    platform: Arc<dyn Platform>,
    /// Where the strict settings are written. ssh runs in here and gets the file
    /// by its bare name, because it does not quote the path for a jump host.
    dir: PathBuf,
    /// The user's and the system's own config files.
    includes: Vec<PathBuf>,
    /// Whether this ssh knows the settings from version 8.7.
    is_8_7: OnceCell<bool>,
}

impl Ssh {
    pub fn new(platform: Arc<dyn Platform>, dir: PathBuf, includes: Vec<PathBuf>) -> Self {
        Self { platform, dir, includes, is_8_7: OnceCell::new() }
    }

    /// Starts ssh. Dropping the result ends it, along with any helper it started.
    pub async fn launch(&self, host: &HostAlias, command: &RemoteCommand<'_>) -> AppResult<Launched> {
        self.start(vec!["-T".into(), "-n".into()], host, Some(command.line())).await
    }

    async fn start(&self, options: Vec<String>, host: &HostAlias, line: Option<String>) -> AppResult<Launched> {
        let is_8_7 = *self.is_8_7.get_or_init(|| self.detect_8_7()).await;
        let mut args = vec!["-F".to_owned(), CONFIG_FILE.to_owned()];
        // Also here, in case the file is changed by something else.
        args.extend(["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes"].map(str::to_owned));
        args.extend(options);
        args.extend(["--".to_owned(), host.as_str().to_owned()]);
        args.extend(line);
        self.spawn(args, Some(self.config(is_8_7))).await
    }

    /// Asks ssh for its own defaults: no config file is read and nothing is contacted.
    async fn detect_8_7(&self) -> bool {
        let args = ["-F", "none", "-G", "--", "localhost"].map(str::to_owned).to_vec();
        let Ok(launched) = self.spawn(args, None).await else { return false };
        let output = timeout(LOCAL_LIMIT, Self::output(launched)).await;
        output.is_ok_and(|output| output.stdout.contains("sessiontype "))
    }

    /// Starts ssh after writing `config` to its file.
    async fn spawn(&self, args: Vec<String>, config: Option<String>) -> AppResult<Launched> {
        let program = platform::ssh_program().and_then(|path| path.into_os_string().into_string().ok());
        let program = program.ok_or_else(|| {
            AppError::new(
                ErrorCode::Ssh,
                "The OpenSSH client was not found. In Windows, add \"OpenSSH Client\" under Settings, System, Optional features.",
            )
        })?;
        let dir = self.dir.clone();
        let spec = LaunchSpec {
            invocation: Invocation::Direct { program, args },
            cwd: self.dir.clone(),
            // No window that asks for a password, whatever the user has set up.
            env: vec![("SSH_ASKPASS_REQUIRE".into(), "never".into())],
        };
        let platform = self.platform.clone();
        tokio::task::spawn_blocking(move || {
            write_if_changed(&dir, config.as_deref())
                .map_err(|e| AppError::new(ErrorCode::Storage, format!("Could not write the settings for ssh: {e}")))?;
            platform.launch(&spec).map_err(|message| AppError::new(ErrorCode::Ssh, message))
        })
        .await
        .unwrap_or_else(|_| Err(AppError::new(ErrorCode::Internal, "Something went wrong while starting ssh.")))
    }

    fn config(&self, is_8_7: bool) -> String {
        let mut config = STRICT_SETTINGS.to_owned();
        if is_8_7 {
            config.push_str(STRICT_SETTINGS_8_7);
        }
        for path in &self.includes {
            // ssh reads a backslash as an escape character here.
            let path = path.to_string_lossy().replace('\\', "/");
            config.push_str(&format!("Include \"{path}\"\n"));
        }
        config
    }

    async fn output(launched: Launched) -> Output {
        let Launched { mut child, tree } = launched;
        drop(child.stdin.take());
        let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
        let (code, stdout, stderr) = tokio::join!(
            async {
                let status = child.wait().await;
                // A proxy command that is left over would keep the pipes open.
                let _ = tree.kill();
                status.ok().and_then(platform::exit_code)
            },
            read(stdout),
            read(stderr),
        );
        Output { code, stdout, stderr }
    }
}

impl Remote for Ssh {
    async fn run(
        &self,
        host: &HostAlias,
        command: &RemoteCommand<'_>,
        limit: Duration,
    ) -> Result<Output, RunError> {
        let launched = self.launch(host, command).await.map_err(RunError::Launch)?;
        timeout(limit, Self::output(launched)).await.map_err(|_| RunError::TimedOut)
    }

    async fn user(&self, host: &HostAlias) -> Option<String> {
        // -G prints the settings for a host. It does not connect.
        let launched = self.start(vec!["-G".into()], host, None).await.ok()?;
        let output = timeout(LOCAL_LIMIT, Self::output(launched)).await.ok()?;
        output.stdout.lines().find_map(|line| line.strip_prefix("user ")).map(|user| user.trim().to_owned())
    }
}

fn write_if_changed(dir: &Path, config: Option<&str>) -> io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let Some(config) = config else { return Ok(()) };
    let file = dir.join(CONFIG_FILE);
    if std::fs::read(&file).is_ok_and(|current| current == config.as_bytes()) {
        return Ok(());
    }
    std::fs::write(file, config)
}

/// Reads to the end but keeps only the beginning.
async fn read(pipe: Option<impl AsyncRead + Unpin>) -> String {
    let mut kept = Vec::new();
    if let Some(mut pipe) = pipe {
        let _ = (&mut pipe).take(MAX_OUTPUT).read_to_end(&mut kept).await;
        let _ = tokio::io::copy(&mut pipe, &mut tokio::io::sink()).await;
    }
    String::from_utf8_lossy(&kept).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strict_settings_come_before_the_users_own() {
        let platform = platform::current(PathBuf::new());
        let ssh = Ssh::new(platform, PathBuf::new(), vec![PathBuf::from(r"C:\Users\Jane Doe\.ssh\config")]);
        let config = ssh.config(true);
        assert!(!ssh.config(false).contains("SessionType"));
        let position = |text: &str| config.find(text).unwrap_or_else(|| panic!("{text} is missing"));
        let include = position("Include \"C:/Users/Jane Doe/.ssh/config\"\n");
        for setting in ["StrictHostKeyChecking yes\n", "BatchMode yes\n", "UpdateHostKeys no\n", "SessionType default\n", "ForwardAgent no\n"] {
            assert!(position(setting) < include);
        }
        // Nothing may limit them to certain hosts.
        assert!(!config.contains("Host ") && !config.contains("Match "));
    }
}
