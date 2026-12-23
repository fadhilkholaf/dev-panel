//! Suggests commands for a folder. Only reads files; never runs anything.

use std::fs::File;
use std::io::Read;
use std::path::Path;

use serde_json::Value;

use crate::model::ScriptSuggestion;

const MAX_PACKAGE_JSON: u64 = 1024 * 1024;
const MAX_SCRIPTS: usize = 200;
const MAX_SCRIPT_TEXT: usize = 300;

#[derive(Default, Debug)]
pub struct Detected {
    pub package_manager: Option<String>,
    pub suggestions: Vec<ScriptSuggestion>,
    pub warning: Option<String>,
}

/// Whether a .env file is present. Its contents are never read.
pub fn has_env_file(dir: &Path) -> bool {
    [".env", ".env.local"].iter().any(|name| dir.join(name).is_file())
}

pub fn package_scripts(dir: &Path) -> Detected {
    let file = dir.join("package.json");
    if !file.is_file() {
        return Detected::default();
    }
    let json = match read_json(&file) {
        Ok(json) => json,
        Err(reason) => {
            return Detected {
                warning: Some(format!("package.json could not be read ({reason}), so no commands are suggested.")),
                ..Detected::default()
            }
        }
    };
    let manager = package_manager(dir, &json);
    let scripts = json.get("scripts").and_then(Value::as_object);
    let suggestions = scripts
        .into_iter()
        .flatten()
        .filter(|(name, _)| {
            // Hooks such as "prebuild" run by themselves with "build".
            !["pre", "post"].iter().any(|hook| {
                name.strip_prefix(hook).is_some_and(|base| scripts.is_some_and(|s| s.contains_key(base)))
            })
        })
        .filter_map(|(name, script)| {
            // It becomes the command's name, so it must be acceptable as one.
            crate::validate::name(name, "command").ok()?;
            Some(ScriptSuggestion {
                name: name.clone(),
                command_line: format!("{manager} run {}", quoted_script_name(name)?),
                script: script.as_str()?.chars().take(MAX_SCRIPT_TEXT).collect(),
            })
        })
        .take(MAX_SCRIPTS)
        .collect();
    Detected { package_manager: Some(manager.to_owned()), suggestions, warning: None }
}

fn read_json(file: &Path) -> Result<Value, String> {
    let mut text = String::new();
    let mut reader = File::open(file).map_err(|e| e.to_string())?.take(MAX_PACKAGE_JSON + 1);
    reader.read_to_string(&mut text).map_err(|e| e.to_string())?;
    if text.len() as u64 > MAX_PACKAGE_JSON {
        return Err("the file is too large".into());
    }
    serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|_| "it is not valid JSON".into())
}

/// Script names come from a file that may be someone else's code. A name that
/// could be read as an option or break out of its quotes is not suggested.
fn quoted_script_name(name: &str) -> Option<String> {
    if name.is_empty() || name.starts_with('-') || name.chars().any(|c| c == '"' || c == '\\' || c.is_control()) {
        return None;
    }
    let plain = name.chars().all(|c| c.is_alphanumeric() || "_-:./@".contains(c));
    Some(if plain { name.to_owned() } else { format!("\"{name}\"") })
}

fn package_manager(dir: &Path, json: &Value) -> &'static str {
    let declared = json.get("packageManager").and_then(Value::as_str).unwrap_or_default();
    let known = ["bun", "pnpm", "yarn", "npm"];
    if let Some(name) = known.into_iter().find(|name| declared.split('@').next() == Some(name)) {
        return name;
    }
    let lockfiles = [
        ("bun.lock", "bun"),
        ("bun.lockb", "bun"),
        ("pnpm-lock.yaml", "pnpm"),
        ("yarn.lock", "yarn"),
    ];
    lockfiles.into_iter().find(|(file, _)| dir.join(file).is_file()).map_or("npm", |(_, name)| name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn detect(package_json: &str, lockfile: Option<&str>) -> Detected {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("package.json"), package_json).unwrap();
        if let Some(name) = lockfile {
            fs::write(dir.path().join(name), "").unwrap();
        }
        package_scripts(dir.path())
    }

    #[test]
    fn suggests_scripts_for_the_right_package_manager() {
        let json = r#"{"scripts":{"dev":"vite","prebuild":"x","build":"y","preview":"z"}}"#;
        for (lockfile, manager) in
            [(None, "npm"), (Some("bun.lock"), "bun"), (Some("pnpm-lock.yaml"), "pnpm"), (Some("yarn.lock"), "yarn")]
        {
            let found = detect(json, lockfile);
            let lines: Vec<_> = found.suggestions.iter().map(|s| s.command_line.clone()).collect();
            // "prebuild" is a hook of "build"; "preview" is not a hook of anything.
            assert_eq!(lines.len(), 3);
            assert!(lines.contains(&format!("{manager} run dev")));
            assert!(lines.contains(&format!("{manager} run preview")));
        }
        let declared = detect(r#"{"packageManager":"pnpm@9.1.0","scripts":{}}"#, Some("bun.lock"));
        assert_eq!(declared.package_manager.as_deref(), Some("pnpm"));
    }

    #[test]
    fn hostile_script_names_stay_one_argument_or_are_dropped() {
        let json = r#"{"scripts":{"a & calc":"x","--eval":"x","q\"uote":"x","ok:sub":"x"}}"#;
        let found = detect(json, None);
        assert_eq!(found.suggestions.len(), 2);
        for suggestion in &found.suggestions {
            let parts = crate::validate::split_command_line(&suggestion.command_line).unwrap();
            assert_eq!(parts, ["npm", "run", suggestion.name.as_str()]);
        }
    }

    #[test]
    fn names_that_could_not_be_saved_are_not_suggested() {
        let json = format!(r#"{{"scripts":{{"dev:{}":"x","  ":"x","ok":"x"}}}}"#, "a".repeat(100));
        assert_eq!(detect(&json, None).suggestions.len(), 1);
    }

    #[test]
    fn bad_package_json_is_a_warning_and_missing_one_is_not() {
        assert!(detect("{oops", None).warning.is_some());
        assert!(detect(r#"{"scripts":[1,2]}"#, None).suggestions.is_empty());
        assert!(detect("\u{feff}{\"scripts\":{\"dev\":\"x\"}}", None).suggestions.len() == 1);
        let empty = tempfile::tempdir().unwrap();
        let found = package_scripts(empty.path());
        assert!(found.warning.is_none() && found.suggestions.is_empty());
    }
}
