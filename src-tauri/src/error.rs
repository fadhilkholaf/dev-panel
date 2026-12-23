use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    InvalidInput,
    NotFound,
    AlreadyRunning,
    StillRunning,
    ShuttingDown,
    Storage,
    ProcessChanged,
    AccessDenied,
    Protected,
    HostKeyUnknown,
    HostKeyChanged,
    SshAuth,
    Unreachable,
    Ssh,
    /// The server answered, but the command failed there.
    Remote,
    SudoRefused,
    /// It is not known whether a restart happened.
    Unconfirmed,
    Internal,
}

/// The one error type the UI sees. `message` is shown to the user as is, so it
/// must never contain environment variable values.
#[derive(Debug, Clone, Serialize)]
pub struct AppError {
    pub code: ErrorCode,
    pub message: String,
    /// What ssh or a server said, word for word.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// Something to copy, such as a sudoers rule.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub example: Option<String>,
}

pub type AppResult<T> = Result<T, AppError>;

impl AppError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self { code, message: message.into(), detail: None, example: None }
    }

    /// Adds the original text, made safe to show. Nothing if it is empty.
    pub fn with_detail(mut self, text: &str) -> Self {
        self.detail = Some(clean(text)).filter(|text| !text.is_empty());
        self
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InvalidInput, message)
    }

    pub fn not_found(what: &str) -> Self {
        Self::new(ErrorCode::NotFound, format!("That {what} no longer exists."))
    }
}

/// No control characters except line breaks, and not endless.
fn clean(text: &str) -> String {
    const MAX: usize = 4_000;
    let kept = text.chars().filter(|&c| c == '\n' || !c.is_control()).take(MAX);
    kept.collect::<String>().trim().to_owned()
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for AppError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detail_is_plain_and_bounded() {
        let detail = |text: &str| AppError::invalid("x").with_detail(text).detail;
        assert_eq!(detail("a\x1b[31mb\r\nc\x07\0\r\n").as_deref(), Some("a[31mb\nc"));
        assert_eq!(detail(&"x".repeat(100_000)).unwrap().len(), 4_000);
        assert_eq!(detail(" \r\n"), None);
    }
}
