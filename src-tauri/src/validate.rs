//! Checks on everything that arrives from the UI or the settings file.

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf, Prefix};

use reqwest::Url;

use crate::error::{AppError, AppResult};
use crate::model::{CommandConfig, CommandInput, EnvVar, Site, SiteInput};

const MAX_NAME: usize = 80;
/// cmd.exe refuses lines over 8191 characters; leave room for its own quoting.
const MAX_COMMAND_LINE: usize = 7000;
const MAX_ENV_VARS: usize = 100;
const MAX_ENV_VALUE: usize = 16 * 1024;
const MAX_PATH_LEN: usize = 1024;
const MAX_URL: usize = 2048;
/// More often would be a burden for the site.
pub const MIN_INTERVAL_SECS: u32 = 10;
pub const MAX_INTERVAL_SECS: u32 = 24 * 60 * 60;
pub const MAX_TIMEOUT_SECS: u32 = 60;

pub fn name(raw: &str, what: &str) -> AppResult<String> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(AppError::invalid(format!("Give the {what} a name.")));
    }
    if name.chars().count() > MAX_NAME {
        return Err(AppError::invalid(format!(
            "The {what} name is too long. Use at most {MAX_NAME} characters."
        )));
    }
    if name.chars().any(char::is_control) {
        return Err(AppError::invalid(format!("The {what} name contains a control character.")));
    }
    Ok(name.to_owned())
}

/// An address to check. Without a scheme, https is assumed, or http for this
/// computer.
pub fn site_url(raw: &str) -> AppResult<Url> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err(AppError::invalid("Enter the address of the site."));
    }
    if raw.len() > MAX_URL || raw.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(AppError::invalid("The address is too long or contains spaces."));
    }
    let parse = |text: &str| {
        Url::parse(text).map_err(|_| AppError::invalid("That is not a web address. Example: https://example.com"))
    };
    let mut url = if raw.contains("://") {
        parse(raw)?
    } else {
        let mut url = parse(&format!("https://{raw}"))?;
        if matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")) {
            url = parse(&format!("http://{raw}"))?;
        }
        url
    };
    if !matches!(url.scheme(), "http" | "https") {
        return Err(AppError::invalid("Only addresses that start with http:// or https:// can be checked."));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(AppError::invalid(
            "Leave the user name and password out of the address. They would be saved as plain text.",
        ));
    }
    url.set_fragment(None);
    Ok(url)
}

/// Validates a site and gives it an id if it is new.
pub fn site(input: SiteInput) -> AppResult<Site> {
    let url = site_url(&input.url)?;
    let name = match input.name.trim() {
        "" => url.host_str().unwrap_or_default().chars().take(MAX_NAME).collect(),
        given => name(given, "site")?,
    };
    if !(MIN_INTERVAL_SECS..=MAX_INTERVAL_SECS).contains(&input.interval_secs) {
        return Err(AppError::invalid(format!(
            "The interval must be between {MIN_INTERVAL_SECS} seconds and 24 hours."
        )));
    }
    if !(1..=MAX_TIMEOUT_SECS).contains(&input.timeout_secs) {
        return Err(AppError::invalid(format!("The timeout must be between 1 and {MAX_TIMEOUT_SECS} seconds.")));
    }
    Ok(Site {
        id: input.id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        name,
        url: url.into(),
        interval_secs: input.interval_secs,
        timeout_secs: input.timeout_secs,
    })
}

/// Validates a command and gives it an id if it is new.
pub fn command(input: CommandInput) -> AppResult<CommandConfig> {
    let name = name(&input.name, "command")?;
    let command_line = input.command_line.trim().to_owned();
    if command_line.is_empty() {
        return Err(AppError::invalid("Enter the command to run."));
    }
    if command_line.len() > MAX_COMMAND_LINE {
        return Err(AppError::invalid("The command line is too long."));
    }
    if command_line.chars().any(|c| c.is_control() && c != '\t') {
        return Err(AppError::invalid("The command must be a single line without control characters."));
    }
    if !input.use_shell {
        split_command_line(&command_line)?;
    }
    Ok(CommandConfig {
        id: input.id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        name,
        command_line,
        cwd: relative_or_absolute_dir(&input.cwd)?,
        use_shell: input.use_shell,
        env: env(input.env)?,
    })
}

fn relative_or_absolute_dir(raw: &str) -> AppResult<String> {
    let cwd = raw.trim();
    if cwd.len() > MAX_PATH_LEN || cwd.chars().any(char::is_control) {
        return Err(AppError::invalid("The working folder is not a valid path."));
    }
    Ok(cwd.to_owned())
}

fn env(vars: Vec<EnvVar>) -> AppResult<Vec<EnvVar>> {
    if vars.len() > MAX_ENV_VARS {
        return Err(AppError::invalid(format!("Use at most {MAX_ENV_VARS} environment variables.")));
    }
    let mut seen = HashSet::new();
    vars.into_iter()
        .map(|var| {
            let name = var.name.trim().to_owned();
            if name.is_empty() {
                return Err(AppError::invalid("An environment variable has no name."));
            }
            if name.len() > 256 || name.contains('=') || name.chars().any(char::is_control) {
                // Not repeated in the message: it may be a pasted KEY=secret line.
                return Err(AppError::invalid(
                    "An environment variable name is not valid. Anything after \"=\" belongs in the value field.",
                ));
            }
            // Never echo the value itself in an error.
            if var.value.contains('\0') || var.value.len() > MAX_ENV_VALUE {
                return Err(AppError::invalid(format!("The value of {name} is not valid.")));
            }
            // Windows treats Path and PATH as the same variable.
            if !seen.insert(name.to_uppercase()) {
                return Err(AppError::invalid(format!("{name} is listed twice.")));
            }
            Ok(EnvVar { name, value: var.value })
        })
        .collect()
}

/// Checks that a project folder exists and is one that commands can run in.
pub fn project_dir(raw: &str) -> AppResult<PathBuf> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > MAX_PATH_LEN || raw.chars().any(char::is_control) {
        return Err(AppError::invalid("That is not a valid folder path."));
    }
    let path = Path::new(raw);
    if !path.is_absolute() {
        return Err(AppError::invalid("Choose a folder by its full path."));
    }
    usable_dir(path)
}

/// The folder a command runs in, checked to exist.
pub fn workdir(project_path: &str, cwd: &str) -> AppResult<PathBuf> {
    let path = Path::new(cwd.trim());
    // "C:api" means "api in whatever folder this app was started from".
    if matches!(path.components().next(), Some(Component::Prefix(_))) && !path.has_root() {
        return Err(AppError::invalid("Write the full path, for example C:\\projects\\api."));
    }
    usable_dir(&resolve_workdir(project_path, cwd))
}

pub fn resolve_workdir(project_path: &str, cwd: &str) -> PathBuf {
    let joined = Path::new(project_path).join(cwd.trim());
    std::path::absolute(&joined).unwrap_or(joined)
}

fn usable_dir(path: &Path) -> AppResult<PathBuf> {
    // cmd.exe cannot use \\server\share as its current folder. It silently falls
    // back to C:\Windows, so a script would run in the wrong place.
    if let Some(Component::Prefix(prefix)) = path.components().next() {
        if !matches!(prefix.kind(), Prefix::Disk(_)) {
            return Err(AppError::invalid(
                "Network and special paths are not supported. Map the folder to a drive letter first.",
            ));
        }
    }
    if !path.is_dir() {
        return Err(AppError::invalid(format!("Folder not found: {}", path.display())));
    }
    std::path::absolute(path).map_err(|_| AppError::invalid("That is not a valid folder path."))
}

/// Splits a command line into a program and its arguments.
///
/// Double quotes group words and `\"` is a literal quote. Every other backslash
/// is kept, so Windows paths need no escaping.
pub fn split_command_line(line: &str) -> AppResult<Vec<String>> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut in_word = false;
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' if chars.peek() == Some(&'"') => {
                current.push('"');
                in_word = true;
                chars.next();
            }
            '"' => {
                quoted = !quoted;
                in_word = true;
            }
            c if c.is_whitespace() && !quoted => {
                if in_word {
                    parts.push(std::mem::take(&mut current));
                    in_word = false;
                }
            }
            // Without a shell these would be passed on as plain text, which is
            // never what someone typing "a && b" wants.
            '&' | '|' | '<' | '>' if !quoted => {
                return Err(AppError::invalid(format!(
                    "\"{c}\" only works in a shell. Turn on \"Run through the Windows shell\", or put it in double quotes."
                )));
            }
            c => {
                current.push(c);
                in_word = true;
            }
        }
    }
    if quoted {
        return Err(AppError::invalid(
            "A double quote is not closed. If a quoted path ends in a backslash, remove that backslash.",
        ));
    }
    if in_word {
        parts.push(current);
    }
    if parts.first().is_none_or(|program| program.is_empty()) {
        return Err(AppError::invalid("Enter the command to run."));
    }
    Ok(parts)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(line: &str) -> CommandInput {
        CommandInput {
            id: None,
            name: "dev".into(),
            command_line: line.into(),
            cwd: String::new(),
            use_shell: false,
            env: vec![],
        }
    }

    fn var(name: &str, value: &str) -> EnvVar {
        EnvVar { name: name.into(), value: value.into() }
    }

    #[test]
    fn splits_words_quotes_and_windows_paths() {
        let split = |s| split_command_line(s).unwrap();
        assert_eq!(split("npm run dev"), ["npm", "run", "dev"]);
        assert_eq!(split(r#""C:\Program Files\x\y.exe"  --a "b c""#), [r"C:\Program Files\x\y.exe", "--a", "b c"]);
        assert_eq!(split(r"php C:\app\artisan serve"), ["php", r"C:\app\artisan", "serve"]);
        assert_eq!(split(r#"echo \"hi\" """#), ["echo", "\"hi\"", ""]);
        assert_eq!(split(r#"a "x && y""#), ["a", "x && y"]);
    }

    #[test]
    fn rejects_unclosed_quotes_and_shell_syntax() {
        assert!(split_command_line(r#"npm "run dev"#).is_err());
        assert!(split_command_line(r#""""#).is_err());
        for line in ["a && b", "a | b", "a > b", "a < b"] {
            assert!(split_command_line(line).unwrap_err().message.contains("shell"));
        }
    }

    #[test]
    fn shell_commands_may_use_shell_syntax() {
        assert!(command(CommandInput { use_shell: true, ..input("a && b") }).is_ok());
        assert!(command(input("a && b")).is_err());
    }

    #[test]
    fn rejects_multi_line_commands() {
        assert!(command(input("npm run dev\ncalc")).is_err());
        assert!(command(CommandInput { use_shell: true, ..input("a\r\nb") }).is_err());
    }

    #[test]
    fn checks_environment_variables_without_leaking_values() {
        assert!(env(vec![var("A", "1"), var("B", "x=y")]).is_ok());
        assert!(env(vec![var("", "1")]).is_err());
        assert!(env(vec![var("A=B", "1")]).is_err());
        assert!(env(vec![var("Path", "1"), var("PATH", "2")]).is_err());
        let error = env(vec![var("KEY", "hunter2\0")]).err().unwrap();
        assert!(!error.message.contains("hunter2"));
        let error = env(vec![var("KEY=hunter2", "")]).err().unwrap();
        assert!(!error.message.contains("hunter2"));
    }

    #[test]
    fn project_folder_must_be_an_existing_absolute_folder() {
        let dir = tempfile::tempdir().unwrap();
        assert!(project_dir(dir.path().to_str().unwrap()).is_ok());
        assert!(project_dir(dir.path().join("missing").to_str().unwrap()).is_err());
        assert!(project_dir("relative").is_err());
        assert!(project_dir("").is_err());
    }

    #[cfg(windows)]
    #[test]
    fn network_folders_are_refused() {
        for path in [r"\\server\share", r"\\?\C:\Windows", r"\\.\C:\Windows"] {
            assert!(project_dir(path).unwrap_err().message.contains("Network"), "{path}");
        }
    }

    #[test]
    fn working_folder_resolves_against_the_project() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("api")).unwrap();
        let root = dir.path().to_str().unwrap();
        assert_eq!(workdir(root, "").unwrap(), dir.path().components().collect::<PathBuf>());
        assert_eq!(workdir(root, "api").unwrap(), dir.path().join("api"));
        assert!(workdir(root, "nope").is_err());
        #[cfg(windows)]
        for drive_relative in ["C:", "C:api"] {
            assert!(workdir(root, drive_relative).unwrap_err().message.contains("full path"));
        }
    }

    #[test]
    fn site_addresses() {
        let ok = |raw: &str| site_url(raw).unwrap().to_string();
        assert_eq!(ok(" https://example.com/health?x=1#top "), "https://example.com/health?x=1");
        assert_eq!(ok("example.com"), "https://example.com/");
        assert_eq!(ok("example.com:8443/up"), "https://example.com:8443/up");
        assert_eq!(ok("localhost:3000"), "http://localhost:3000/");
        assert_eq!(ok("127.0.0.1:3000"), "http://127.0.0.1:3000/");
        assert_eq!(ok("[::1]:3000"), "http://[::1]:3000/");
        for bad in ["", "https://", "file:///C:/x", "ftp://example.com", "javascript:alert(1)", "https://a b.com",
            "https://me:secret@example.com", "https://me@example.com", "me:secret@example.com", "https://a\nb.com"]
        {
            assert!(site_url(bad).is_err(), "{bad:?}");
        }
        assert!(site_url(&format!("https://example.com/{}", "x".repeat(3000))).is_err());
        // The message is shown and could be logged.
        assert!(!site_url("https://me:secret@example.com").unwrap_err().message.contains("secret"));
    }

    #[test]
    fn sites_have_sane_limits() {
        let input = |name: &str, interval_secs, timeout_secs| SiteInput {
            id: None, name: name.into(), url: "https://example.com".into(), interval_secs, timeout_secs,
        };
        assert_eq!(site(input(" ", 60, 10)).unwrap().name, "example.com");
        assert_eq!(site(input("Shop", 60, 10)).unwrap().name, "Shop");
        for (interval, timeout) in [(0, 10), (9, 10), (86_401, 10), (60, 0), (60, 61)] {
            assert!(site(input("x", interval, timeout)).is_err());
        }
    }
}
