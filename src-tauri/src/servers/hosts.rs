//! Reads Host aliases from the user's SSH config, to suggest them. Nothing else
//! in the file is used or passed on.

use std::collections::BTreeSet;
use std::path::Path;

use super::names::HostAlias;

const MAX_FILE: u64 = 1024 * 1024;
const MAX_HOSTS: usize = 500;

pub fn aliases(config: &Path) -> Vec<String> {
    let small_enough = std::fs::metadata(config).is_ok_and(|m| m.is_file() && m.len() <= MAX_FILE);
    let text = if small_enough { std::fs::read(config).unwrap_or_default() } else { Vec::new() };
    parse(&String::from_utf8_lossy(&text))
}

fn parse(text: &str) -> Vec<String> {
    let mut found = BTreeSet::new();
    for line in text.lines() {
        let line = line.trim();
        let Some((keyword, rest)) = line.split_once(|c: char| c.is_whitespace() || c == '=') else { continue };
        if keyword.eq_ignore_ascii_case("host") {
            let names = rest.trim_start_matches(|c: char| c.is_whitespace() || c == '=').split_whitespace();
            // Patterns such as "*.example.com" and "!web" are not valid aliases.
            found.extend(
                names
                    .take_while(|name| !name.starts_with('#'))
                    .filter_map(|name| HostAlias::parse(name.trim_matches('"')).ok())
                    .map(|host| host.as_str().to_owned()),
            );
        }
    }
    found.into_iter().take(MAX_HOSTS).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_aliases_but_not_patterns() {
        let config = "Host web db\r\n  HostName 192.0.2.1\nhost=\"quoted\"\nHOST *\n Host *.example.com !web x? staging # note\n#Host old\nHostName nope\nMatch host foo\nHost";
        assert_eq!(parse(config), ["db", "quoted", "staging", "web"]);
    }

    #[test]
    fn a_missing_file_gives_no_suggestions() {
        assert!(aliases(Path::new("does/not/exist")).is_empty());
    }
}
