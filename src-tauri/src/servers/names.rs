//! Names that end up in an ssh command line. Only the types here are accepted
//! by the rest of this module, and `parse` is the only way to make one.

use std::fmt;

use crate::error::{AppError, AppResult};

const MAX_LEN: usize = 253;

/// A Host alias from the user's SSH config, or a plain host name.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct HostAlias(String);

impl HostAlias {
    pub fn parse(raw: &str) -> AppResult<Self> {
        let host = raw.trim();
        if host.is_empty() {
            return Err(AppError::invalid("Enter the SSH host."));
        }
        if host.contains(['@', ':', '/']) {
            return Err(AppError::invalid(
                "Enter only a host name or an alias. Set the user and port for it in your SSH config.",
            ));
        }
        // A leading "-" would be read as an option of ssh.
        let valid = host.len() <= MAX_LEN
            && host.starts_with(|c: char| c.is_ascii_alphanumeric())
            && host.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c));
        if !valid {
            return Err(AppError::invalid(
                "An SSH host may contain only letters, digits, dots, hyphens and underscores, and must start with a letter or digit.",
            ));
        }
        Ok(Self(host.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// The full name of a systemd service, such as "nginx.service". It contains no
/// character that means anything to a shell, a sudoers file or systemctl.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct UnitName(String);

impl UnitName {
    pub fn parse(raw: &str) -> AppResult<Self> {
        const OTHER_TYPES: [&str; 10] = [
            ".socket", ".device", ".mount", ".automount", ".swap", ".target", ".path", ".timer", ".slice",
            ".scope",
        ];
        let raw = raw.trim();
        if raw.is_empty() {
            return Err(AppError::invalid("Enter the name of the service."));
        }
        if OTHER_TYPES.iter().any(|suffix| raw.ends_with(suffix)) {
            return Err(AppError::invalid("Only services can be added, not other kinds of systemd units."));
        }
        let stem = raw.strip_suffix(".service").unwrap_or(raw);
        let valid = stem.len() + ".service".len() <= MAX_LEN
            && stem.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
            && stem.chars().all(|c| c.is_ascii_alphanumeric() || "._-@:".contains(c));
        if !valid {
            return Err(AppError::invalid(
                "A service name may contain only letters, digits and . _ - @ : and must start with a letter or digit.",
            ));
        }
        if stem.ends_with('@') {
            return Err(AppError::invalid(
                "This is a template. Add the instance after the \"@\", for example worker@1.",
            ));
        }
        Ok(Self(format!("{stem}.service")))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for UnitName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Everything that could add an argument, an option or a second command.
    const HOSTILE: [&str; 24] = [
        "", " ", "-oProxyCommand=calc", "-", "--help", "a b", "a;b", "a&b", "a|b", "a$(b)", "a`b`", "a>b", "a<b",
        "a\nb", "a\rb", "a\0b", "a'b", "a\"b", "a\\b", "a*", "a?", "a[b]", "a%h", "ä",
    ];

    #[test]
    fn hosts_are_plain_names() {
        for good in ["web", "web-1", "my_server", "example.com", "192.0.2.1", "Prod.EU"] {
            assert_eq!(HostAlias::parse(good).unwrap().as_str(), good);
        }
        assert_eq!(HostAlias::parse(" web ").unwrap().as_str(), "web");
        for bad in HOSTILE.into_iter().chain(["root@web", "web:22", "ssh://web", "a/b", ".web", "_web", "a,b"]) {
            assert!(HostAlias::parse(bad).is_err(), "{bad:?}");
        }
        assert!(HostAlias::parse(&"a".repeat(MAX_LEN + 1)).is_err());
        assert!(HostAlias::parse("root@web").unwrap_err().message.contains("SSH config"));
    }

    #[test]
    fn services_get_their_suffix() {
        for (raw, full) in [
            ("nginx", "nginx.service"),
            (" nginx.service ", "nginx.service"),
            ("php8.2-fpm", "php8.2-fpm.service"),
            ("worker@1", "worker@1.service"),
            ("getty@tty1.service", "getty@tty1.service"),
            ("dbus-org.freedesktop.resolve1", "dbus-org.freedesktop.resolve1.service"),
        ] {
            assert_eq!(UnitName::parse(raw).unwrap().as_str(), full);
        }
    }

    #[test]
    fn other_units_and_unsafe_names_are_refused() {
        let others = [".service", "@.service", "worker@", "worker@.service", "backup.timer", "a.socket", "/etc/x", "a/b", "a,b", "a=b", "a~", "a#b", "a!b", "(a)", "{a}"];
        for bad in HOSTILE.into_iter().chain(others) {
            assert!(UnitName::parse(bad).is_err(), "{bad:?}");
        }
        assert!(UnitName::parse(&"a".repeat(MAX_LEN)).is_err());
    }
}
