//! Every command that this app can run on a server. There is no other way to
//! run one: `Ssh` accepts only this type.

use super::names::UnitName;

pub const RECENT_LINES: u32 = 500;

pub enum RemoteCommand<'a> {
    Status(&'a [UnitName]),
    Restart(&'a UnitName),
    /// The same with sudo, which must not ask for a password.
    SudoRestart(&'a UnitName),
    Logs { unit: &'a UnitName, live: bool },
}

/// What `systemctl show` is asked for.
const PROPERTIES: &str =
    "Id,Names,LoadState,ActiveState,SubState,Result,MainPID,NRestarts,ActiveEnterTimestamp,Description";

impl RemoteCommand<'_> {
    /// The line that ssh passes to the login shell on the server. It works in any
    /// shell, because neither the fixed text nor a UnitName contains a character
    /// that is special in one. `env` rather than `LC_ALL=C cmd` for the same
    /// reason; it makes messages English, so they can be recognised.
    pub fn line(&self) -> String {
        match self {
            Self::Status(units) => {
                let units: Vec<&str> = units.iter().map(UnitName::as_str).collect();
                format!("env LC_ALL=C systemctl show --no-pager --property={PROPERTIES} {}", units.join(" "))
            }
            Self::Restart(unit) => format!("env LC_ALL=C systemctl --no-ask-password restart {unit}"),
            // Exactly what the sudoers example allows, so no extra options here.
            Self::SudoRestart(unit) => format!("env LC_ALL=C sudo -n systemctl restart {unit}"),
            Self::Logs { unit, live } => {
                let follow = if *live { " --follow" } else { "" };
                format!(
                    "env LC_ALL=C journalctl --no-pager --output=short-iso --lines={RECENT_LINES}{follow} --unit={unit}"
                )
            }
        }
    }
}

/// A rule that allows `SudoRestart` for one service and nothing else.
pub fn sudoers_rule(user: Option<&str>, unit: &UnitName) -> String {
    let is_plain = |user: &&str| {
        user.starts_with(|c: char| c.is_ascii_lowercase() || c == '_')
            && user.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "_-".contains(c))
    };
    let user = user.filter(is_plain).unwrap_or("your-user");
    // A colon separates parts of a sudoers line unless it is escaped.
    let unit = unit.as_str().replace(':', "\\:");
    format!("{user} ALL=(root) NOPASSWD: /usr/bin/systemctl restart {unit}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit(name: &str) -> UnitName {
        UnitName::parse(name).unwrap()
    }

    #[test]
    fn builds_exactly_these_commands() {
        let (web, db) = (unit("nginx"), unit("worker@1"));
        assert_eq!(
            RemoteCommand::Status(&[web.clone(), db.clone()]).line(),
            "env LC_ALL=C systemctl show --no-pager --property=Id,Names,LoadState,ActiveState,SubState,Result,MainPID,NRestarts,ActiveEnterTimestamp,Description nginx.service worker@1.service"
        );
        assert_eq!(RemoteCommand::Restart(&web).line(), "env LC_ALL=C systemctl --no-ask-password restart nginx.service");
        assert_eq!(RemoteCommand::SudoRestart(&db).line(), "env LC_ALL=C sudo -n systemctl restart worker@1.service");
        assert_eq!(
            RemoteCommand::Logs { unit: &web, live: false }.line(),
            "env LC_ALL=C journalctl --no-pager --output=short-iso --lines=500 --unit=nginx.service"
        );
        assert_eq!(
            RemoteCommand::Logs { unit: &web, live: true }.line(),
            "env LC_ALL=C journalctl --no-pager --output=short-iso --lines=500 --follow --unit=nginx.service"
        );
    }

    #[test]
    fn the_sudoers_example_allows_one_command_for_one_user() {
        assert_eq!(
            sudoers_rule(Some("deploy"), &unit("nginx")),
            "deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart nginx.service"
        );
        assert!(sudoers_rule(Some("deploy"), &unit("a:b")).ends_with(r"restart a\:b.service"));
        for odd in [None, Some("ALL"), Some("%wheel"), Some(r"corp\me"), Some("a b"), Some("")] {
            assert!(sudoers_rule(odd, &unit("nginx")).starts_with("your-user "), "{odd:?}");
        }
    }
}
