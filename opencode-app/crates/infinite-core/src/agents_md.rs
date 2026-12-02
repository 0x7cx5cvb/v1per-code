//! A user-switchable project instruction set, kept separate from the workspace AGENTS.md.
//!
//! One global switch, stored beside the rest of this crate's state so the CLI sidecar and every
//! desktop shell read the same value. While it is on, the active instruction set is written to
//! `<data>/agents-md/AGENTS.md` and that path is added to the sidecar's `instructions` config, so
//! every model request carries it instead of the workspace AGENTS.md.
//!
//! There is no instruction text baked into the binary: this ships only the mechanism (toggle,
//! presets, character cap). Three sources feed the preset list, in addition to "Default":
//! - [`bundled`] (repository folder): read-only presets from an `agents/*.md` folder at the
//!   repository root, shared by both desktop shells — the same files work for Rune and for the
//!   Electron app. Add, edit or remove a `.md` file there and a rebuild picks it up.
//! - [`bundled`] (local folder): read-only presets from `.md` files the user drops into
//!   `<data>/agents-md/custom/` on their own machine. Never committed to git, never shared; a
//!   manual, file-based way to add a preset without opening the dialog.
//! - the user's own saved presets, kept in this module's state file, editable from the dialog.
//!
//! "Default" (nothing explicitly picked) is not always empty: [`default_content`] reads
//! `agents/default.md` from the repository folder when one exists, so a checkout can ship a real
//! default for everyone who builds from it, without baking anything into the binary.

use crate::host;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// What "Default" falls back to when the repository has no `agents/default.md`: nothing.
const FALLBACK_DEFAULT: &str = "";
/// Stay below the sidecar's default request-body cap after JSON escaping.
pub const MAX_CONTENT: usize = 750_000;
pub const MAX_PRESETS: usize = 20;
pub const MAX_NAME: usize = 80;

#[derive(Clone)]
pub struct Preset {
    pub id: String,
    pub name: String,
    pub content: String,
}

#[derive(Default)]
struct State {
    enabled: bool,
    /// `Some` even when empty: an explicit empty string means "on, inject nothing".
    content: Option<String>,
    presets: Vec<Preset>,
}

pub fn file_path() -> PathBuf {
    host::data_dir().join("agents-md.json")
}

/// The file the sidecar reads as project instructions.
pub fn instruction_file() -> PathBuf {
    host::data_dir().join("agents-md").join("AGENTS.md")
}

fn read() -> State {
    let Ok(text) = std::fs::read_to_string(file_path()) else {
        return State::default();
    };
    let Ok(value) = serde_json::from_str::<Value>(&text) else {
        return State::default();
    };
    State {
        enabled: value.get("enabled").and_then(Value::as_bool).unwrap_or(false),
        content: value
            .get("content")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
        presets: value
            .get("presets")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| {
                        Some(Preset {
                            id: item.get("id")?.as_str()?.to_owned(),
                            name: item.get("name")?.as_str()?.to_owned(),
                            content: item.get("content")?.as_str()?.to_owned(),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default(),
    }
}

fn write(state: &State) -> Result<(), String> {
    let file = file_path();
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let mut value = json!({ "enabled": state.enabled });
    if let Some(content) = &state.content {
        value["content"] = Value::String(content.clone());
    }
    value["presets"] = Value::Array(
        state
            .presets
            .iter()
            .map(|preset| {
                json!({ "id": preset.id, "name": preset.name, "content": preset.content })
            })
            .collect(),
    );
    let temp = file.with_extension("json.tmp");
    std::fs::write(&temp, value.to_string()).map_err(|e| e.to_string())?;
    std::fs::rename(&temp, &file).map_err(|e| e.to_string())
}

pub fn enabled() -> bool {
    read().enabled
}

/// `true` when the user saved their own content, including an explicit empty string.
pub fn custom() -> bool {
    read().content.is_some()
}

/// The active instruction set: the user's content when present, else [`default_content`].
pub fn content() -> String {
    read().content.unwrap_or_else(default_content)
}

/// The user's own saved presets (editable and deletable from the dialog).
pub fn presets() -> Vec<Preset> {
    read().presets
}

/// Where the repository-shared presets live: an `agents` folder at the repository root, staged
/// next to each desktop's running executable the same way the Tor and WARP helpers are staged
/// (packaging is not wired yet — see VENDOR.md/CONTRIBUTING.md), or, when running from a cargo
/// checkout, the folder in the repository itself, resolved relative to this crate's own path.
fn repo_dir() -> Option<PathBuf> {
    let staged = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("agents")));
    if let Some(dir) = staged
        && dir.is_dir()
    {
        return Some(dir);
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()? // crates/
        .parent()? // opencode-app/
        .parent()? // repository root
        .join("agents");
    dev.is_dir().then_some(dev)
}

/// Where this machine's own presets live: a folder under this app's data directory that nothing
/// ships with and nothing syncs — the user's own `.md` files, dropped in by hand.
fn local_dir() -> PathBuf {
    host::data_dir().join("agents-md").join("custom")
}

/// `.md` files directly inside `dir`, skipping `default.md` (reserved for [`default_content`]).
/// The file name without its extension is the preset's name; `id_prefix` keeps bundled ids from
/// different sources apart (`repo:<name>`, `local:<name>`). A missing or unreadable folder
/// yields no presets, not an error.
fn read_md_files(dir: &Path, id_prefix: &str) -> Vec<Preset> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().and_then(|ext| ext.to_str()) == Some("md"))
        .filter_map(|path| {
            let name = path.file_stem()?.to_str()?.to_owned();
            if name.eq_ignore_ascii_case("default") {
                return None;
            }
            let content = std::fs::read_to_string(&path).ok()?;
            Some(Preset { id: format!("{id_prefix}:{name}"), name, content })
        })
        .collect()
}

/// Read-only presets: the repository's shared `agents/*.md` folder, plus whatever `.md` files
/// this user dropped into their own local folder. Sorted together by name.
pub fn bundled() -> Vec<Preset> {
    let mut presets = Vec::new();
    if let Some(dir) = repo_dir() {
        presets.extend(read_md_files(&dir, "repo"));
    }
    presets.extend(read_md_files(&local_dir(), "local"));
    presets.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    presets
}

/// Where a user can drop their own `.md` presets by hand, for a settings surface to show.
pub fn local_folder() -> String {
    local_dir().to_string_lossy().into_owned()
}

/// What "Default" resolves to: `agents/default.md` from the repository's shared folder when the
/// checkout has one, else [`FALLBACK_DEFAULT`]. The user's own local folder is never consulted
/// here — a personal default would silently change what "Default" means on just one machine.
pub fn default_content() -> String {
    repo_dir()
        .and_then(|dir| std::fs::read_to_string(dir.join("default.md")).ok())
        .unwrap_or_else(|| FALLBACK_DEFAULT.to_owned())
}

/// Writes the instruction file the sidecar reads. Disabled means an empty file, so nothing is
/// injected even though the path stays configured.
pub fn sync() -> Result<(), String> {
    let state = read();
    let next = if state.enabled {
        state.content.unwrap_or_else(default_content)
    } else {
        String::new()
    };
    let file = instruction_file();
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    if std::fs::read_to_string(&file).ok().as_deref() == Some(next.as_str()) {
        return Ok(());
    }
    let temp = file.with_extension("md.tmp");
    std::fs::write(&temp, next.as_bytes()).map_err(|e| e.to_string())?;
    std::fs::rename(&temp, &file).map_err(|e| e.to_string())
}

/// Config `instructions` entries for the sidecar. The path stays configured at all times; the
/// file itself carries the on/off state, so a toggle needs no restart.
pub fn instructions() -> Vec<String> {
    vec![instruction_file().to_string_lossy().into_owned()]
}

pub fn set_enabled(value: bool) -> Result<(), String> {
    let mut state = read();
    state.enabled = value;
    write(&state)?;
    sync()
}

pub fn set_content(value: &str) -> Result<(), String> {
    if value.len() > MAX_CONTENT {
        return Err(format!("content exceeds {MAX_CONTENT} characters"));
    }
    let mut state = read();
    state.content = Some(value.to_owned());
    write(&state)?;
    sync()
}

pub fn reset_content() -> Result<(), String> {
    let mut state = read();
    state.content = None;
    write(&state)?;
    sync()
}

/// Id of the preset matching the active content: `default`, a saved preset's id, a bundled
/// preset's id, or `custom`.
pub fn active_preset() -> String {
    let state = read();
    let Some(content) = state.content else {
        return "default".into();
    };
    if content == default_content() {
        return "default".into();
    }
    match state
        .presets
        .iter()
        .chain(bundled().iter())
        .find(|preset| preset.content == content)
    {
        Some(preset) => preset.id.clone(),
        None => "custom".into(),
    }
}

pub fn save_preset(name: &str, value: &str) -> Result<Preset, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("preset name is required".into());
    }
    if trimmed.len() > MAX_NAME {
        return Err(format!("preset name exceeds {MAX_NAME} characters"));
    }
    if value.len() > MAX_CONTENT {
        return Err(format!("preset content exceeds {MAX_CONTENT} characters"));
    }
    let mut state = read();
    let existing = state
        .presets
        .iter()
        .position(|preset| preset.name.to_lowercase() == trimmed.to_lowercase());
    if existing.is_none() && state.presets.len() >= MAX_PRESETS {
        return Err(format!("preset limit is {MAX_PRESETS}"));
    }
    let preset = match existing {
        Some(index) => Preset {
            name: trimmed.to_owned(),
            content: value.to_owned(),
            ..state.presets[index].clone()
        },
        None => Preset {
            id: new_id(&state.presets),
            name: trimmed.to_owned(),
            content: value.to_owned(),
        },
    };
    match existing {
        Some(index) => state.presets[index] = preset.clone(),
        None => state.presets.push(preset.clone()),
    }
    state.content = Some(value.to_owned());
    write(&state)?;
    sync()?;
    Ok(preset)
}

pub fn delete_preset(id: &str) -> Result<bool, String> {
    let mut state = read();
    let before = state.presets.len();
    state.presets.retain(|preset| preset.id != id);
    if state.presets.len() == before {
        return Ok(false);
    }
    write(&state)?;
    Ok(true)
}

fn new_id(presets: &[Preset]) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let mut attempt = 0u32;
    loop {
        let id = format!("{now:x}{attempt:x}");
        if !presets.iter().any(|preset| preset.id == id) {
            return id;
        }
        attempt += 1;
    }
}

/// Full state for a settings surface: what is on, what would be injected, what presets exist.
/// `bundled` and `presets` are kept apart because only `presets` (the user's own) can be
/// deleted.
pub fn state() -> Value {
    let state = read();
    let active = active_preset();
    json!({
        "enabled": state.enabled,
        "custom": state.content.is_some(),
        "content": state.content.clone().unwrap_or_else(default_content),
        "default": default_content(),
        "max": MAX_CONTENT,
        "maxPresets": MAX_PRESETS,
        "file": instruction_file().to_string_lossy(),
        "localFolder": local_folder(),
        "active": active,
        "bundled": bundled()
            .iter()
            .map(|preset| json!({ "id": preset.id, "name": preset.name, "length": preset.content.len() }))
            .collect::<Vec<_>>(),
        "presets": state
            .presets
            .iter()
            .map(|preset| json!({ "id": preset.id, "name": preset.name, "length": preset.content.len() }))
            .collect::<Vec<_>>(),
    })
}

/// Reads a preset's content by id, for the settings surface: `default`
/// ([`default_content`]), a bundled preset (`repo:<name>` or `local:<name>`), or one of the
/// user's saved presets.
pub fn preset_content(id: &str) -> Option<String> {
    if id == "default" {
        return Some(default_content());
    }
    if id.starts_with("repo:") || id.starts_with("local:") {
        return bundled().into_iter().find(|preset| preset.id == id).map(|preset| preset.content);
    }
    presets().into_iter().find(|preset| preset.id == id).map(|preset| preset.content)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    // These tests read and write the real `agents/` folder at the repository root (the dev
    // fallback `repo_dir()` resolves to), so they must not run concurrently with each other.
    static REPO_DIR_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn ships_with_no_fallback_instructions() {
        assert_eq!(FALLBACK_DEFAULT, "");
    }

    #[test]
    fn limits_match_the_ported_ui() {
        assert_eq!(MAX_PRESETS, 20);
        assert_eq!(MAX_NAME, 80);
        assert_eq!(MAX_CONTENT, 750_000);
    }

    #[test]
    fn default_preset_id_resolves_to_default_content() {
        let _guard = REPO_DIR_LOCK.lock().unwrap();
        assert_eq!(preset_content("default"), Some(default_content()));
    }

    #[test]
    fn unknown_preset_id_resolves_to_nothing() {
        assert_eq!(preset_content("does-not-exist"), None);
    }

    /// Verifies the "automatic" path end to end: dropping `agents/default.md` into the
    /// repository's shared folder changes what `default_content()` (and so `preset_content`,
    /// `content()` when nothing is explicitly set, and `sync()`) resolve to, and the file never
    /// shows up as its own selectable chip in `bundled()`.
    #[test]
    fn default_md_in_the_repo_folder_drives_the_automatic_default() {
        let _guard = REPO_DIR_LOCK.lock().unwrap();
        let dir = repo_dir().expect("the repository's agents/ folder must exist for this test");
        let marker = dir.join("default.md");
        assert!(!marker.exists(), "a real agents/default.md would make this test change live behavior");
        std::fs::write(&marker, "Automatic default from the repository.").unwrap();
        let result = std::panic::catch_unwind(|| {
            assert_eq!(default_content(), "Automatic default from the repository.");
            assert_eq!(preset_content("default"), Some("Automatic default from the repository.".to_owned()));
            assert!(
                !bundled().iter().any(|preset| preset.name.eq_ignore_ascii_case("default")),
                "default.md must not also appear as its own chip"
            );
        });
        std::fs::remove_file(&marker).unwrap();
        result.unwrap();
    }

    #[test]
    fn bundled_merges_the_repo_and_local_folders() {
        let _guard = REPO_DIR_LOCK.lock().unwrap();
        let dir = repo_dir().expect("the repository's agents/ folder must exist for this test");
        let marker = dir.join("__agents_md_test_probe.md");
        std::fs::write(&marker, "probe content").unwrap();
        let result = std::panic::catch_unwind(|| {
            let found = bundled().into_iter().find(|preset| preset.id == "repo:__agents_md_test_probe");
            assert_eq!(found.map(|preset| preset.content), Some("probe content".to_owned()));
        });
        std::fs::remove_file(&marker).unwrap();
        result.unwrap();
    }
}
