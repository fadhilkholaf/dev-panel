//! Projects, commands, servers and sites, saved as one JSON file in the app data folder.

use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Deserializer, Serialize};

use crate::error::{AppError, AppResult, ErrorCode};
use crate::model::{now_ms, CommandConfig, Preferences, Project, Server, Site};

const VERSION: u32 = 1;

#[derive(Clone, Serialize, Deserialize)]
pub struct Settings {
    version: u32,
    pub projects: Vec<Project>,
    #[serde(default)]
    pub servers: Vec<Server>,
    #[serde(default)]
    pub sites: Vec<Site>,
    #[serde(default, deserialize_with = "preferences_or_default")]
    pub preferences: Preferences,
}

/// A theme nobody knows is no reason to treat the projects as damaged.
fn preferences_or_default<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Preferences, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).unwrap_or_default())
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            version: VERSION,
            projects: Vec::new(),
            servers: Vec::new(),
            sites: Vec::new(),
            preferences: Preferences::default(),
        }
    }
}

impl Settings {
    pub fn project_mut(&mut self, id: &str) -> AppResult<&mut Project> {
        self.projects.iter_mut().find(|p| p.id == id).ok_or_else(|| AppError::not_found("project"))
    }

    pub fn server_mut(&mut self, id: &str) -> AppResult<&mut Server> {
        self.servers.iter_mut().find(|s| s.id == id).ok_or_else(|| AppError::not_found("server"))
    }
}

pub struct Store {
    file: PathBuf,
    /// None until the file has been read. Nothing is written before that, so a
    /// file that is only temporarily unreadable is never overwritten.
    settings: Mutex<Option<Settings>>,
    notice: Mutex<Option<String>>,
}

impl Store {
    pub fn new(dir: &Path) -> Self {
        Self { file: dir.join("settings.json"), settings: Mutex::new(None), notice: Mutex::new(None) }
    }

    /// A message to show once, such as "your settings file was damaged".
    pub fn take_notice(&self) -> Option<String> {
        lock(&self.notice).take()
    }

    pub fn projects(&self) -> AppResult<Vec<Project>> {
        self.read(|settings| settings.projects.clone())
    }

    pub fn servers(&self) -> AppResult<Vec<Server>> {
        self.read(|settings| settings.servers.clone())
    }

    pub fn sites(&self) -> AppResult<Vec<Site>> {
        self.read(|settings| settings.sites.clone())
    }

    pub fn server(&self, id: &str) -> AppResult<Server> {
        self.read(|s| s.servers.iter().find(|server| server.id == id).cloned())?
            .ok_or_else(|| AppError::not_found("server"))
    }

    pub fn preferences(&self) -> AppResult<Preferences> {
        self.read(|settings| settings.preferences.clone())
    }

    pub fn project(&self, id: &str) -> AppResult<Project> {
        self.read(|s| s.projects.iter().find(|p| p.id == id).cloned())?
            .ok_or_else(|| AppError::not_found("project"))
    }

    pub fn command(&self, command_id: &str) -> AppResult<(Project, CommandConfig)> {
        self.read(|s| {
            s.projects.iter().find_map(|project| {
                let command = project.commands.iter().find(|c| c.id == command_id)?;
                Some((project.clone(), command.clone()))
            })
        })?
        .ok_or_else(|| AppError::not_found("command"))
    }

    /// Applies a change and saves it. If either step fails, nothing changes.
    pub fn update<T>(&self, change: impl FnOnce(&mut Settings) -> AppResult<T>) -> AppResult<T> {
        let mut guard = lock(&self.settings);
        let mut next = self.loaded(&mut guard)?.clone();
        let result = change(&mut next)?;
        self.save(&next)
            .map_err(|e| AppError::new(ErrorCode::Storage, format!("Could not save your settings: {e}")))?;
        *guard = Some(next);
        Ok(result)
    }

    fn read<T>(&self, f: impl FnOnce(&Settings) -> T) -> AppResult<T> {
        let mut guard = lock(&self.settings);
        self.loaded(&mut guard).map(|settings| f(settings))
    }

    fn loaded<'a>(&self, slot: &'a mut Option<Settings>) -> AppResult<&'a mut Settings> {
        if slot.is_none() {
            *slot = Some(self.load()?);
        }
        Ok(slot.as_mut().expect("just filled"))
    }

    fn load(&self) -> AppResult<Settings> {
        let storage_error = |e: std::io::Error| {
            AppError::new(
                ErrorCode::Storage,
                format!("Could not read your settings from {}: {e}", self.file.display()),
            )
        };
        let bytes = match fs::read(&self.file) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Settings::default()),
            Err(e) => return Err(storage_error(e)),
        };
        // Some editors add a byte order mark when the file is edited by hand.
        let json = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes);
        let problem = match serde_json::from_slice::<Settings>(json) {
            Ok(settings) if settings.version <= VERSION => return Ok(settings),
            Ok(_) => "was made by a newer version of this app",
            Err(_) => "is damaged",
        };
        let aside = self.file.with_file_name(format!("settings.set-aside-{}.json", now_ms()));
        fs::rename(&self.file, &aside).map_err(storage_error)?;
        *lock(&self.notice) = Some(format!(
            "Your settings file {problem}, so the app started empty. The old file was kept as {}.",
            aside.display()
        ));
        Ok(Settings::default())
    }

    /// Writes a temporary file and renames it over the old one, so a crash or
    /// power loss cannot leave a half-written settings file.
    fn save(&self, settings: &Settings) -> std::io::Result<()> {
        if let Some(dir) = self.file.parent() {
            fs::create_dir_all(dir)?;
        }
        let temp = self.file.with_extension("json.tmp");
        let mut file = fs::File::create(&temp)?;
        file.write_all(&serde_json::to_vec_pretty(settings)?)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, &self.file)
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Theme;

    fn project(id: &str) -> Project {
        Project { id: id.into(), name: id.into(), path: "C:\\x".into(), commands: vec![] }
    }

    fn add(store: &Store, id: &str) -> AppResult<()> {
        store.update(|s| {
            s.projects.push(project(id));
            Ok(())
        })
    }

    #[test]
    fn saves_and_loads_again() {
        let dir = tempfile::tempdir().unwrap();
        add(&Store::new(dir.path()), "a").unwrap();
        let reopened = Store::new(dir.path());
        assert_eq!(reopened.projects().unwrap().len(), 1);
        assert!(reopened.take_notice().is_none());
        // This file could have been written before preferences existed.
        let old = r#"{"version":1,"projects":[],"preferences":{"theme":"dark"}}"#;
        let settings: Settings = serde_json::from_str(old).unwrap();
        assert_eq!(settings.preferences, Preferences { theme: Theme::Dark, ..Preferences::default() });
        assert!(serde_json::from_str::<Settings>(r#"{"version":1,"projects":[]}"#).is_ok());
        let unknown = r#"{"version":1,"projects":[],"preferences":{"theme":"Pink"}}"#;
        let settings: Settings = serde_json::from_str(unknown).unwrap();
        assert_eq!(settings.preferences, Preferences::default());
    }

    #[test]
    fn a_byte_order_mark_is_not_damage() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("settings.json"), "\u{feff}{\"version\":1,\"projects\":[]}").unwrap();
        let store = Store::new(dir.path());
        assert!(store.projects().is_ok());
        assert!(store.take_notice().is_none());
    }

    #[test]
    fn a_failed_change_is_not_kept() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path());
        let result: AppResult<()> = store.update(|s| {
            s.projects.push(project("a"));
            Err(AppError::invalid("no"))
        });
        assert!(result.is_err());
        assert!(store.projects().unwrap().is_empty());
    }

    #[test]
    fn a_damaged_or_newer_file_is_set_aside_not_overwritten() {
        for content in ["{ not json", r#"{"version":99,"projects":[]}"#] {
            let dir = tempfile::tempdir().unwrap();
            fs::write(dir.path().join("settings.json"), content).unwrap();
            let store = Store::new(dir.path());
            assert!(store.projects().unwrap().is_empty());
            assert!(store.take_notice().is_some());
            add(&store, "a").unwrap();
            let kept = fs::read_dir(dir.path())
                .unwrap()
                .filter_map(Result::ok)
                .find(|e| e.file_name().to_string_lossy().contains("set-aside"))
                .expect("old file kept");
            assert_eq!(fs::read_to_string(kept.path()).unwrap(), content);
        }
    }

    #[test]
    fn an_unreadable_file_is_an_error_and_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        // A folder in place of the file makes reading fail with something other than NotFound.
        fs::create_dir(dir.path().join("settings.json")).unwrap();
        let store = Store::new(dir.path());
        assert!(store.projects().is_err());
        assert!(add(&store, "a").is_err());
        assert!(dir.path().join("settings.json").is_dir());
    }
}
