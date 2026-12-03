//! Off-thread async worker bridging `infinite_core` into Rune's UI poll loop.

use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::mpsc;

use rune::Waker;

#[derive(Clone, Debug)]
pub struct RouteDiagnostic {
    pub id: String,
    pub label: String,
    pub detail: String,
    pub ready: bool,
    pub advanced: bool,
}

#[derive(Clone, Debug)]
pub struct HistoryEntry {
    pub time_label: String,
    pub mode: String,
    pub ok: bool,
    pub ip: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LookSettings {
    pub dialog_opacity: u8,
    pub modal_w: f32,
    pub modal_h: f32,
    pub bg_path: String,
    pub bg_opacity: u8,
    /// Blur of the background picture or video, 0 (sharp) to 100.
    pub bg_blur: u8,
    /// "fill" covers the window (cropping the picture), "fit" shows all of it.
    pub bg_fit: String,
    /// The video background holds still on its current frame.
    pub bg_paused: bool,
    /// Color of links, sliders and highlights ("#rrggbb"), or "" for the theme's.
    pub accent_color: String,
    pub text_color: String,
    pub composer_color: String,
    pub composer_opacity: u8,
    /// Outline drawn around the composer box ("#rrggbb"), or "" for none.
    pub composer_border: String,
    pub recovery_color: String,
    pub recovery_opacity: u8,
    pub rainbow_target: String,
    pub show_all_modes: bool,
    pub verbose_status: bool,
    pub win_dictation: bool,
}

/// The settings window opens this big. Wide enough for every tab at once.
pub const DEFAULT_MODAL_W: f32 = 1120.0;
pub const DEFAULT_MODAL_H: f32 = 840.0;

/// The sizes this window shipped with before it was made bigger. A stored value equal to one is
/// treated as untouched, so the bigger default reaches installs that never resized by hand.
const LEGACY_MODAL_W: [f32; 2] = [720.0, 960.0];
const LEGACY_MODAL_H: [f32; 2] = [640.0, 760.0];

impl Default for LookSettings {
    fn default() -> Self {
        Self {
            dialog_opacity: 95,
            modal_w: DEFAULT_MODAL_W,
            modal_h: DEFAULT_MODAL_H,
            bg_path: String::new(),
            bg_opacity: 78,
            bg_blur: 0,
            bg_fit: "fill".into(),
            bg_paused: false,
            accent_color: String::new(),
            text_color: String::new(),
            composer_color: String::new(),
            composer_opacity: 100,
            composer_border: String::new(),
            recovery_color: String::new(),
            recovery_opacity: 100,
            rainbow_target: "text".into(),
            show_all_modes: false,
            verbose_status: false,
            win_dictation: false,
        }
    }
}

pub(crate) fn look_file() -> std::path::PathBuf {
    infinite_core::host::state_dir().join("infinite-look.json")
}

fn history_file() -> std::path::PathBuf {
    infinite_core::host::state_dir().join("infinite-history.json")
}

pub fn load_look() -> LookSettings {
    let mut s = LookSettings::default();
    let Ok(raw) = std::fs::read_to_string(look_file()) else {
        return s;
    };
    let Ok(v) = serde_json::from_str::<Value>(&raw) else {
        return s;
    };
    if let Some(n) = v["dialogOpacity"].as_u64() {
        s.dialog_opacity = n.min(100) as u8;
    }
    if let Some(w) = v["modalW"].as_f64() {
        let w = (w as f32).clamp(420.0, 1280.0);
        if !LEGACY_MODAL_W.contains(&w) {
            s.modal_w = w;
        }
    }
    if let Some(h) = v["modalH"].as_f64() {
        let h = (h as f32).clamp(320.0, 960.0);
        if !LEGACY_MODAL_H.contains(&h) {
            s.modal_h = h;
        }
    }
    if let Some(p) = v["bgPath"].as_str() {
        s.bg_path = p.to_string();
    }
    if let Some(n) = v["bgOpacity"].as_u64() {
        s.bg_opacity = n.min(100) as u8;
    }
    if let Some(n) = v["bgBlur"].as_u64() {
        s.bg_blur = n.min(100) as u8;
    }
    if let Some(b) = v["bgPaused"].as_bool() {
        s.bg_paused = b;
    }
    if let Some(c) = v["accentColor"].as_str() {
        s.accent_color = c.to_string();
    }
    if let Some(f) = v["bgFit"].as_str() {
        s.bg_fit = if f == "fit" { "fit".into() } else { "fill".into() };
    }
    if let Some(c) = v["textColor"].as_str() {
        s.text_color = c.to_string();
    }
    if let Some(c) = v["composerColor"].as_str() {
        s.composer_color = c.to_string();
    }
    if let Some(n) = v["composerOpacity"].as_u64() {
        s.composer_opacity = n.min(100) as u8;
    }
    if let Some(c) = v["composerBorder"].as_str() {
        s.composer_border = c.to_string();
    }
    if let Some(c) = v["recoveryColor"].as_str() {
        s.recovery_color = c.to_string();
    }
    if let Some(n) = v["recoveryOpacity"].as_u64() {
        s.recovery_opacity = n.min(100) as u8;
    }
    if let Some(r) = v["rainbowTarget"].as_str() {
        s.rainbow_target = if r == "background" { "background".into() } else { "text".into() };
    }
    if let Some(b) = v["showAllModes"].as_bool() {
        s.show_all_modes = b;
    }
    if let Some(b) = v["verboseStatus"].as_bool() {
        s.verbose_status = b;
    }
    if let Some(b) = v["winDictation"].as_bool() {
        s.win_dictation = b;
    }
    s
}

pub fn save_look(s: &LookSettings) {
    let file = look_file();
    if let Some(parent) = file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let body = json!({
        "dialogOpacity": s.dialog_opacity,
        "modalW": s.modal_w,
        "modalH": s.modal_h,
        "bgPath": s.bg_path,
        "bgOpacity": s.bg_opacity,
        "bgBlur": s.bg_blur,
        "bgFit": s.bg_fit,
        "bgPaused": s.bg_paused,
        "accentColor": s.accent_color,
        "textColor": s.text_color,
        "composerColor": s.composer_color,
        "composerOpacity": s.composer_opacity,
        "composerBorder": s.composer_border,
        "recoveryColor": s.recovery_color,
        "recoveryOpacity": s.recovery_opacity,
        "rainbowTarget": s.rainbow_target,
        "showAllModes": s.show_all_modes,
        "verboseStatus": s.verbose_status,
        "winDictation": s.win_dictation,
    });
    let _ = std::fs::write(file, serde_json::to_string_pretty(&body).unwrap_or_default());
}

pub fn load_history() -> Vec<HistoryEntry> {
    let Ok(raw) = std::fs::read_to_string(history_file()) else {
        return Vec::new();
    };
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    items
        .into_iter()
        .take(10)
        .map(|v| HistoryEntry {
            time_label: v["time"].as_str().unwrap_or("").to_string(),
            mode: v["mode"].as_str().unwrap_or("").to_string(),
            ok: v["ok"].as_bool().unwrap_or(false),
            ip: v["ip"].as_str().unwrap_or("").to_string(),
        })
        .collect()
}

pub fn append_history(mode: &str, ok: bool, ip: &str) -> Vec<HistoryEntry> {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let h = (secs / 3600) % 24;
    let m = (secs / 60) % 60;
    let s = secs % 60;
    let mut entries = load_history();
    entries.insert(
        0,
        HistoryEntry {
            time_label: format!("{h:02}:{m:02}:{s:02} UTC"),
            mode: mode.to_string(),
            ok,
            ip: ip.to_string(),
        },
    );
    entries.truncate(10);
    let file = history_file();
    if let Some(parent) = file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let arr: Vec<Value> = entries
        .iter()
        .map(|e| json!({ "time": e.time_label, "mode": e.mode, "ok": e.ok, "ip": e.ip }))
        .collect();
    let _ = std::fs::write(file, serde_json::to_string_pretty(&arr).unwrap_or_default());
    entries
}

#[derive(Clone, Debug)]
pub enum WorkerMsg {
    Booted {
        mode: String,
        auto_rotate: bool,
        fast_rotate: bool,
        attempts: i64,
        country: String,
        custom: String,
        rotate_url: String,
        socks: String,
        chain: String,
        vpn_locations: String,
        warp_engine: String,
        burned: usize,
        ok: bool,
        message: String,
        ip: String,
        provider_status: Value,
        route64_status: Value,
        routes: Vec<RouteDiagnostic>,
        token_stats: infinite_core::watch::TokenStats,
        look: LookSettings,
        history: Vec<HistoryEntry>,
    },
    ModeResult {
        selected: String,
        mode: String,
        ok: bool,
        message: String,
        ip: String,
        needs_restart: bool,
        history: Vec<HistoryEntry>,
    },
    IpChecked {
        ok: bool,
        message: String,
        ip: String,
    },
    OptionsSaved {
        auto_rotate: bool,
        fast_rotate: bool,
        attempts: i64,
        country: String,
        custom: String,
        rotate_url: String,
        socks: String,
        chain: String,
        vpn_locations: String,
        warp_engine: String,
        burned: usize,
        message: String,
        ok: bool,
    },
    StatusRefreshed {
        provider_status: Value,
        route64_status: Value,
        routes: Vec<RouteDiagnostic>,
        burned: usize,
        message: Option<String>,
        ok: bool,
    },
    ProxyListFetched {
        ok: bool,
        appended: String,
        message: String,
    },
    ProvidersResult {
        ok: bool,
        message: String,
        provider_status: Value,
    },
    DictateResult {
        ok: bool,
        message: String,
    },
    TokensRefreshed(infinite_core::watch::TokenStats),
    WatchStatus {
        message: String,
        ip: Option<String>,
    },
}

fn wake(waker: &Option<Waker>) {
    if let Some(w) = waker {
        w();
    }
}

fn send_wake(tx: &mpsc::Sender<WorkerMsg>, waker: &Option<Waker>, msg: WorkerMsg) {
    let _ = tx.send(msg);
    wake(waker);
}

async fn collect_diagnostics(opts: &Value, route64_status: &Value) -> Vec<RouteDiagnostic> {
    let custom = opts["custom"].as_str().unwrap_or("").trim();
    let socks = opts["socks"].as_str().unwrap_or("").trim();
    let r64_imported = route64_status["imported"].as_bool() == Some(true);
    let wg_ok = infinite_core::install::installed("WIREGUARD".into())
        .await
        .ok()
        .and_then(|v| v["installed"].as_bool())
        .unwrap_or(false);
    let mullvad_ok = infinite_core::vpn_clients::installed("MULLVAD".into())
        .await
        .ok()
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let windscribe_ok = infinite_core::vpn_clients::installed("WINDSCRIBE".into())
        .await
        .ok()
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    vec![
        RouteDiagnostic {
            id: "WARP".into(),
            label: "WARP".into(),
            detail: "Cloudflare WARP tunnel, built into OpenCode.".into(),
            ready: true,
            advanced: false,
        },
        RouteDiagnostic {
            id: "TOR".into(),
            label: "Tor".into(),
            detail: "Tor network. Changes exit node on rotation.".into(),
            ready: true,
            advanced: true,
        },
        RouteDiagnostic {
            id: "PROXY".into(),
            label: "Proxy".into(),
            detail: if custom.is_empty() {
                "Free proxy list (custom list empty).".into()
            } else {
                "Using your custom HTTP/HTTPS proxy list.".into()
            },
            ready: true,
            advanced: true,
        },
        RouteDiagnostic {
            id: "SOCKS".into(),
            label: "SOCKS5".into(),
            detail: if socks.is_empty() {
                "Needs a SOCKS5 list in Settings -> Advanced.".into()
            } else {
                "SOCKS5 list configured.".into()
            },
            ready: !socks.is_empty(),
            advanced: true,
        },
        RouteDiagnostic {
            id: "ROUTE64".into(),
            label: "Route64".into(),
            detail: if !wg_ok {
                "WireGuard is not installed on this computer.".into()
            } else if !r64_imported {
                "Needs your .conf imported in Settings -> Advanced.".into()
            } else {
                "Route64 WireGuard .conf ready.".into()
            },
            ready: wg_ok && r64_imported,
            advanced: true,
        },
        RouteDiagnostic {
            id: "MULLVAD".into(),
            label: "Mullvad".into(),
            detail: if mullvad_ok {
                "Mullvad CLI detected.".into()
            } else {
                "Mullvad app not detected.".into()
            },
            ready: mullvad_ok,
            advanced: true,
        },
        RouteDiagnostic {
            id: "WINDSCRIBE".into(),
            label: "Windscribe".into(),
            detail: if windscribe_ok {
                "Windscribe CLI detected.".into()
            } else {
                "Windscribe app not detected.".into()
            },
            ready: windscribe_ok,
            advanced: true,
        },
        RouteDiagnostic {
            id: "NONE".into(),
            label: "None (Direct)".into(),
            detail: "Direct internet connection without proxy.".into(),
            ready: true,
            advanced: false,
        },
    ]
}

pub fn spawn_boot(
    tx: mpsc::Sender<WorkerMsg>,
    waker: Option<Waker>,
    sidecar_fn: Arc<dyn Fn() -> Option<(String, Option<String>)> + Send + Sync>,
    restart_fn: Arc<dyn Fn() + Send + Sync>,
) {
    let tx_watch = tx.clone();
    let waker_watch = waker.clone();
    infinite_core::watch::start_background_watch(
        sidecar_fn,
        restart_fn,
        Arc::new(move |message, ip| {
            send_wake(&tx_watch, &waker_watch, WorkerMsg::WatchStatus { message, ip });
        }),
    );

    infinite_core::watch::runtime().spawn(async move {
        let _ = infinite_core::providers::ensure_providers().await;
        let prep = infinite_core::engine::prepare_mode().await.unwrap_or(Value::Null);
        let mode = infinite_core::engine::get_mode()
            .ok()
            .and_then(|v| v.as_str().map(ToOwned::to_owned))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "NONE".into());
        let opts = infinite_core::engine::get_options().unwrap_or(Value::Null);
        let auto_rotate = opts["auto"].as_bool().unwrap_or(true);
        let fast_rotate = opts["fast"].as_bool().unwrap_or(false);
        let attempts = opts["attempts"].as_i64().unwrap_or(20);
        let country = opts["country"].as_str().unwrap_or("").to_string();
        let custom = opts["custom"].as_str().unwrap_or("").to_string();
        let rotate_url = opts["rotateUrl"].as_str().unwrap_or("").to_string();
        let socks = opts["socks"].as_str().unwrap_or("").to_string();
        let chain = opts["chain"].as_str().unwrap_or("").to_string();
        let vpn_locations = opts["vpnLocations"].as_str().unwrap_or("").to_string();
        let warp_engine = opts["warpEngine"].as_str().unwrap_or("auto").to_string();
        let burned = opts["burned"].as_u64().unwrap_or(0) as usize;

        let checked = if prep.is_object() {
            prep
        } else {
            infinite_core::engine::check_ip().await.unwrap_or(Value::Null)
        };
        let ok = checked["ok"].as_bool().unwrap_or(true);
        let ip = checked["ip"]
            .as_str()
            .map(ToOwned::to_owned)
            .filter(|s| !s.is_empty())
            .or_else(|| infinite_core::engine::known_ip().ok().and_then(|v| v.as_str().map(ToOwned::to_owned)))
            .unwrap_or_default();
        let message = checked["message"]
            .as_str()
            .map(ToOwned::to_owned)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| if ok { "Ready".into() } else { "Not connected".into() });

        let provider_status = infinite_core::providers::provider_status().await.unwrap_or(Value::Null);
        let route64_status = infinite_core::route64::route64_status().await.unwrap_or(Value::Null);
        let routes = collect_diagnostics(&opts, &route64_status).await;
        let token_stats = infinite_core::watch::get_token_stats();
        let look = load_look();
        let history = load_history();

        send_wake(
            &tx,
            &waker,
            WorkerMsg::Booted {
                mode,
                auto_rotate,
                fast_rotate,
                attempts,
                country,
                custom,
                rotate_url,
                socks,
                chain,
                vpn_locations,
                warp_engine,
                burned,
                ok,
                message,
                ip,
                provider_status,
                route64_status,
                routes,
                token_stats,
                look,
                history,
            },
        );
    });
}

pub fn spawn_set_mode(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>, choice: String) {
    infinite_core::watch::runtime().spawn(async move {
        if choice == "AUTO" {
            // A WARP that is still coming up often fails its first connect; Direct is only the
            // answer after three (packages/app/src/shell/infinite-bar.tsx autoConnect).
            let mut warp = Value::Null;
            for _ in 0..3 {
                warp = infinite_core::engine::switch_mode("WARP".into()).await.unwrap_or(Value::Null);
                if warp["ok"].as_bool() == Some(true) {
                    break;
                }
            }
            if warp["ok"].as_bool() == Some(true) {
                let ip = warp["ip"].as_str().unwrap_or("").to_string();
                let message = warp["message"].as_str().unwrap_or("Auto: connected through WARP.").to_string();
                let history = append_history("WARP", true, &ip);
                send_wake(
                    &tx,
                    &waker,
                    WorkerMsg::ModeResult {
                        selected: "AUTO".into(),
                        mode: "WARP".into(),
                        ok: true,
                        message: format!("Auto: {message}"),
                        ip,
                        needs_restart: true,
                        history,
                    },
                );
                return;
            }
            let direct = infinite_core::engine::switch_mode("NONE".into()).await.unwrap_or(Value::Null);
            let ok = direct["ok"].as_bool().unwrap_or(true);
            let ip = direct["ip"].as_str().unwrap_or("").to_string();
            let history = append_history("NONE", ok, &ip);
            send_wake(
                &tx,
                &waker,
                WorkerMsg::ModeResult {
                    selected: "NONE".into(),
                    mode: "NONE".into(),
                    ok,
                    message: direct["message"]
                        .as_str()
                        .unwrap_or("None (WARP did not connect)")
                        .to_string(),
                    ip,
                    needs_restart: true,
                    history,
                },
            );
            return;
        }

        // Every button goes through the same switch: leave the old mode, connect, answer. A plain
        // `set_mode` only saved the name and never started a tunnel, so the mode changed on screen
        // and nothing was connected.
        let res = infinite_core::engine::switch_mode(choice.clone()).await;
        let current = infinite_core::engine::get_mode()
            .ok()
            .and_then(|v| v.as_str().map(ToOwned::to_owned))
            .unwrap_or_else(|| "NONE".into());
        match res {
            Ok(v) => {
                let ok = v["ok"].as_bool().unwrap_or(false);
                let ip = v["ip"].as_str().unwrap_or("").to_string();
                let selected = if ok { choice.clone() } else { current.clone() };
                let history = append_history(&choice, ok, &ip);
                send_wake(
                    &tx,
                    &waker,
                    WorkerMsg::ModeResult {
                        selected,
                        mode: current,
                        ok,
                        message: v["message"].as_str().unwrap_or("").to_string(),
                        ip,
                        needs_restart: ok,
                        history,
                    },
                );
            }
            Err(e) => {
                let history = append_history(&choice, false, "");
                send_wake(
                    &tx,
                    &waker,
                    WorkerMsg::ModeResult {
                        selected: current.clone(),
                        mode: current,
                        ok: false,
                        message: e,
                        ip: String::new(),
                        needs_restart: false,
                        history,
                    },
                );
            }
        }
    });
}

pub fn spawn_rotate(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>, mode: String) {
    infinite_core::watch::runtime().spawn(async move {
        let res = infinite_core::engine::rotate(mode.clone()).await;
        let current = infinite_core::engine::get_mode()
            .ok()
            .and_then(|v| v.as_str().map(ToOwned::to_owned))
            .unwrap_or(mode);
        match res {
            Ok(v) => {
                let ok = v["ok"].as_bool().unwrap_or(false);
                let ip = v["ip"].as_str().unwrap_or("").to_string();
                let history = append_history(&current, ok, &ip);
                send_wake(
                    &tx,
                    &waker,
                    WorkerMsg::ModeResult {
                        selected: current.clone(),
                        mode: current,
                        ok,
                        message: v["message"].as_str().unwrap_or("Rotated IP").to_string(),
                        ip,
                        needs_restart: ok,
                        history,
                    },
                );
            }
            Err(e) => {
                let history = append_history(&current, false, "");
                send_wake(
                    &tx,
                    &waker,
                    WorkerMsg::ModeResult {
                        selected: current.clone(),
                        mode: current,
                        ok: false,
                        message: e,
                        ip: String::new(),
                        needs_restart: false,
                        history,
                    },
                );
            }
        }
    });
}

/// "New IP": rotates the route in use and reports the address it got. Nothing about the session
/// changes, so the chat, the settings and the sign-in stay where they are; a route that had to be
/// connected first needs the service restarted with its new proxy.
pub fn spawn_new_ip(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>) {
    infinite_core::watch::runtime().spawn(async move {
        let before = infinite_core::engine::get_mode()
            .ok()
            .and_then(|v| v.as_str().map(ToOwned::to_owned))
            .unwrap_or_default();
        let res = infinite_core::engine::new_ip().await;
        let after = infinite_core::engine::get_mode()
            .ok()
            .and_then(|v| v.as_str().map(ToOwned::to_owned))
            .unwrap_or(before.clone());
        match res {
            Ok(v) => {
                let ok = v["ok"].as_bool().unwrap_or(false);
                let ip = v["ip"].as_str().unwrap_or("").to_string();
                let used = v["mode"].as_str().unwrap_or(&after).to_string();
                let history = append_history(&used, ok, &ip);
                send_wake(
                    &tx,
                    &waker,
                    WorkerMsg::ModeResult {
                        selected: if used == "WARP" && before != "WARP" {
                            "AUTO".into()
                        } else {
                            used.clone()
                        },
                        mode: after.clone(),
                        ok,
                        message: v["message"].as_str().unwrap_or("New IP").to_string(),
                        ip,
                        needs_restart: ok && before != after,
                        history,
                    },
                );
            }
            Err(e) => {
                let history = append_history(&after, false, "");
                send_wake(
                    &tx,
                    &waker,
                    WorkerMsg::ModeResult {
                        selected: after.clone(),
                        mode: after,
                        ok: false,
                        message: e,
                        ip: String::new(),
                        needs_restart: false,
                        history,
                    },
                );
            }
        }
    });
}

pub fn spawn_fix_connection(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>) {
    infinite_core::watch::runtime().spawn(async move {
        for candidate in ["WARP", "TOR", "PROXY", "NONE"] {
            if let Ok(v) = infinite_core::engine::switch_mode(candidate.into()).await
                && v["ok"].as_bool() == Some(true)
            {
                let ip = v["ip"].as_str().unwrap_or("").to_string();
                let history = append_history(candidate, true, &ip);
                send_wake(
                    &tx,
                    &waker,
                    WorkerMsg::ModeResult {
                        selected: if candidate == "WARP" { "AUTO".into() } else { candidate.into() },
                        mode: candidate.into(),
                        ok: true,
                        message: format!("Fixed via {candidate}: {}", v["message"].as_str().unwrap_or("connected")),
                        ip,
                        needs_restart: true,
                        history,
                    },
                );
                return;
            }
        }
        send_wake(
            &tx,
            &waker,
            WorkerMsg::IpChecked {
                ok: false,
                message: "No working route found".into(),
                ip: String::new(),
            },
        );
    });
}

pub fn spawn_stop_lock(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>) {
    infinite_core::watch::runtime().spawn(async move {
        let _ = infinite_core::engine::force_unlock(None);
        let _ = infinite_core::engine::shutdown_children();
        let checked = infinite_core::engine::check_ip().await.unwrap_or(Value::Null);
        send_wake(
            &tx,
            &waker,
            WorkerMsg::IpChecked {
                ok: checked["ok"].as_bool().unwrap_or(true),
                message: "Stopped pending connection change".into(),
                ip: checked["ip"].as_str().unwrap_or("").to_string(),
            },
        );
    });
}

pub fn spawn_check_ip(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>) {
    infinite_core::watch::runtime().spawn(async move {
        match infinite_core::engine::check_ip().await {
            Ok(v) => send_wake(
                &tx,
                &waker,
                WorkerMsg::IpChecked {
                    ok: v["ok"].as_bool().unwrap_or(false),
                    message: v["message"].as_str().unwrap_or("").to_string(),
                    ip: v["ip"].as_str().unwrap_or("").to_string(),
                },
            ),
            Err(e) => send_wake(
                &tx,
                &waker,
                WorkerMsg::IpChecked {
                    ok: false,
                    message: e,
                    ip: String::new(),
                },
            ),
        }
    });
}

#[derive(Clone, Debug)]
pub struct SaveOptionsInput {
    pub auto: bool,
    pub fast: bool,
    pub attempts: i64,
    pub country: String,
    pub custom: String,
    pub rotate_url: String,
    pub socks: String,
    pub chain: String,
    pub vpn_locations: String,
    pub warp_engine: String,
}

pub fn spawn_save_options(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>, input: SaveOptionsInput) {
    infinite_core::watch::runtime().spawn(async move {
        let mut opts = infinite_core::engine::get_options().unwrap_or_else(|_| json!({}));
        if let Some(obj) = opts.as_object_mut() {
            obj.insert("auto".into(), Value::Bool(input.auto));
            obj.insert("fast".into(), Value::Bool(input.fast));
            obj.insert("attempts".into(), serde_json::json!(input.attempts.clamp(15, 50)));
            obj.insert("country".into(), Value::String(input.country));
            obj.insert("custom".into(), Value::String(input.custom));
            obj.insert("rotateUrl".into(), Value::String(input.rotate_url));
            obj.insert("socks".into(), Value::String(input.socks));
            obj.insert("chain".into(), Value::String(input.chain));
            obj.insert("vpnLocations".into(), Value::String(input.vpn_locations));
            obj.insert("warpEngine".into(), Value::String(input.warp_engine));
        }
        let ok = infinite_core::engine::set_options(opts).await.is_ok();
        let saved = infinite_core::engine::get_options().unwrap_or_else(|_| json!({}));
        send_wake(
            &tx,
            &waker,
            WorkerMsg::OptionsSaved {
                auto_rotate: saved["auto"].as_bool().unwrap_or(input.auto),
                fast_rotate: saved["fast"].as_bool().unwrap_or(input.fast),
                attempts: saved["attempts"].as_i64().unwrap_or(20),
                country: saved["country"].as_str().unwrap_or("").to_string(),
                custom: saved["custom"].as_str().unwrap_or("").to_string(),
                rotate_url: saved["rotateUrl"].as_str().unwrap_or("").to_string(),
                socks: saved["socks"].as_str().unwrap_or("").to_string(),
                chain: saved["chain"].as_str().unwrap_or("").to_string(),
                vpn_locations: saved["vpnLocations"].as_str().unwrap_or("").to_string(),
                warp_engine: saved["warpEngine"].as_str().unwrap_or("auto").to_string(),
                burned: saved["burned"].as_u64().unwrap_or(0) as usize,
                message: if ok { "Infinite settings saved".into() } else { "Failed saving settings".into() },
                ok,
            },
        );
    });
}

/// "Reset limit": the session is put aside, then the IP is renewed. Restarts the sidecar even when
/// the rotation fails, because the archived credentials must not keep running.
pub fn spawn_reset_limit(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>) {
    infinite_core::watch::runtime().spawn(async move {
        let res = infinite_core::engine::reset_limit().await;
        let current = infinite_core::engine::get_mode()
            .ok()
            .and_then(|v| v.as_str().map(ToOwned::to_owned))
            .unwrap_or_default();
        match res {
            Ok(v) => {
                let ok = v["ok"].as_bool().unwrap_or(false);
                let archived = v["archived"].as_bool().unwrap_or(false);
                let ip = v["ip"].as_str().unwrap_or("").to_string();
                let history = append_history(&current, ok, &ip);
                send_wake(
                    &tx,
                    &waker,
                    WorkerMsg::ModeResult {
                        selected: current.clone(),
                        mode: current,
                        ok,
                        message: v["message"]
                            .as_str()
                            .unwrap_or("Limit reset")
                            .to_string(),
                        ip,
                        needs_restart: ok || archived,
                        history,
                    },
                );
            }
            Err(e) => {
                let history = append_history(&current, false, "");
                send_wake(
                    &tx,
                    &waker,
                    WorkerMsg::ModeResult {
                        selected: current.clone(),
                        mode: current,
                        ok: false,
                        message: e,
                        ip: String::new(),
                        needs_restart: true, // the session may already be archived: restart so the sidecar does not keep its credentials
                        history,
                    },
                );
            }
        }
    });
}
pub fn spawn_clear_burned(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>) {
    infinite_core::watch::runtime().spawn(async move {
        let res = infinite_core::engine::clear_burned().await;
        let opts = infinite_core::engine::get_options().unwrap_or(Value::Null);
        let provider_status = infinite_core::providers::provider_status().await.unwrap_or(Value::Null);
        let route64_status = infinite_core::route64::route64_status().await.unwrap_or(Value::Null);
        let routes = collect_diagnostics(&opts, &route64_status).await;
        let burned = opts["burned"].as_u64().unwrap_or(0) as usize;
        let (ok, message) = match res {
            Ok(v) => (true, v["message"].as_str().map(ToOwned::to_owned)),
            Err(e) => (false, Some(e)),
        };
        send_wake(
            &tx,
            &waker,
            WorkerMsg::StatusRefreshed {
                provider_status,
                route64_status,
                routes,
                burned,
                message,
                ok,
            },
        );
    });
}

pub fn spawn_ensure_providers(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>) {
    infinite_core::watch::runtime().spawn(async move {
        let res = infinite_core::providers::ensure_providers().await;
        let opts = infinite_core::engine::get_options().unwrap_or(Value::Null);
        let provider_status = infinite_core::providers::provider_status().await.unwrap_or(Value::Null);
        let route64_status = infinite_core::route64::route64_status().await.unwrap_or(Value::Null);
        let routes = collect_diagnostics(&opts, &route64_status).await;
        let burned = opts["burned"].as_u64().unwrap_or(0) as usize;
        let (ok, msg) = match res {
            Ok(v) => (
                true,
                Some(format!(
                    "Providers synced ({})",
                    v["added"]
                        .as_array()
                        .map(|a| if a.is_empty() { "up to date".into() } else { format!("+{}", a.len()) })
                        .unwrap_or_else(|| "ok".into())
                )),
            ),
            Err(e) => (false, Some(e)),
        };
        send_wake(
            &tx,
            &waker,
            WorkerMsg::StatusRefreshed {
                provider_status,
                route64_status,
                routes,
                burned,
                message: msg,
                ok,
            },
        );
    });
}

pub fn spawn_refresh_status(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>) {
    infinite_core::watch::runtime().spawn(async move {
        let opts = infinite_core::engine::get_options().unwrap_or(Value::Null);
        let provider_status = infinite_core::providers::provider_status().await.unwrap_or(Value::Null);
        let route64_status = infinite_core::route64::route64_status().await.unwrap_or(Value::Null);
        let routes = collect_diagnostics(&opts, &route64_status).await;
        let burned = opts["burned"].as_u64().unwrap_or(0) as usize;
        send_wake(
            &tx,
            &waker,
            WorkerMsg::StatusRefreshed {
                provider_status,
                route64_status,
                routes,
                burned,
                message: None,
                ok: true,
            },
        );
    });
}

pub enum Route64Action {
    ImportAndUp(String),
    Down,
    Remove,
}

pub fn spawn_route64(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>, action: Route64Action) {
    infinite_core::watch::runtime().spawn(async move {
        let res = match action {
            Route64Action::ImportAndUp(conf) => match infinite_core::route64::import_route64(conf).await {
                Ok(_) => infinite_core::route64::bring_up_route64().await,
                Err(e) => Err(e),
            },
            Route64Action::Down => infinite_core::route64::bring_down_route64().await,
            Route64Action::Remove => infinite_core::route64::remove_route64().await,
        };
        let opts = infinite_core::engine::get_options().unwrap_or(Value::Null);
        let provider_status = infinite_core::providers::provider_status().await.unwrap_or(Value::Null);
        let route64_status = infinite_core::route64::route64_status().await.unwrap_or(Value::Null);
        let routes = collect_diagnostics(&opts, &route64_status).await;
        let burned = opts["burned"].as_u64().unwrap_or(0) as usize;
        let (ok, message) = match res {
            Ok(v) => (
                v["ok"].as_bool().unwrap_or(true),
                v["message"].as_str().map(ToOwned::to_owned),
            ),
            Err(e) => (false, Some(e)),
        };
        send_wake(
            &tx,
            &waker,
            WorkerMsg::StatusRefreshed {
                provider_status,
                route64_status,
                routes,
                burned,
                message,
                ok,
            },
        );
    });
}

/// Restoring writes `auth.json` back, so the sidecar has to restart for the identity to be used.
pub fn spawn_restore_session(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>) {
    infinite_core::watch::runtime().spawn(async move {
        let mode = infinite_core::engine::get_mode()
            .ok()
            .and_then(|v| v.as_str().map(ToOwned::to_owned))
            .unwrap_or_default();
        match infinite_core::engine::restore_session().await {
            Ok(v) => send_wake(
                &tx,
                &waker,
                WorkerMsg::ModeResult {
                    selected: mode.clone(),
                    mode,
                    ok: v["ok"].as_bool().unwrap_or(true),
                    message: v["message"].as_str().unwrap_or("Session identity restored").to_string(),
                    ip: v["ip"].as_str().unwrap_or("").to_string(),
                    needs_restart: v["ok"].as_bool() == Some(true),
                    history: Vec::new(),
                },
            ),
            Err(e) => send_wake(
                &tx,
                &waker,
                WorkerMsg::IpChecked {
                    ok: false,
                    message: e,
                    ip: String::new(),
                },
            ),
        }
    });
}

pub fn spawn_refresh_tokens(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>) {
    infinite_core::watch::runtime().spawn(async move {
        let stats = infinite_core::watch::get_token_stats();
        send_wake(&tx, &waker, WorkerMsg::TokensRefreshed(stats));
    });
}

pub fn spawn_fetch_proxy_list(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>, url: String) {
    infinite_core::watch::runtime().spawn(async move {
        let trimmed = url.trim().to_string();
        if trimmed.is_empty() {
            return;
        }
        match infinite_core::engine::fetch_list(trimmed).await {
            Ok(v) if v["ok"].as_bool() == Some(true) => {
                let text = v["text"].as_str().unwrap_or("").trim().to_string();
                let count = text.lines().filter(|l| !l.trim().is_empty()).count();
                send_wake(
                    &tx,
                    &waker,
                    WorkerMsg::ProxyListFetched {
                        ok: true,
                        appended: text,
                        message: format!("List downloaded (+{count} entries). Press Save to use it."),
                    },
                );
            }
            Ok(v) => {
                send_wake(
                    &tx,
                    &waker,
                    WorkerMsg::ProxyListFetched {
                        ok: false,
                        appended: String::new(),
                        message: v["message"]
                            .as_str()
                            .unwrap_or("Could not download proxy list URL.")
                            .to_string(),
                    },
                );
            }
            Err(e) => {
                send_wake(
                    &tx,
                    &waker,
                    WorkerMsg::ProxyListFetched {
                        ok: false,
                        appended: String::new(),
                        message: e,
                    },
                );
            }
        }
    });
}

pub fn spawn_use_free_list(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>) {
    infinite_core::watch::runtime().spawn(async move {
        let mut opts = infinite_core::engine::get_options().unwrap_or_else(|_| json!({}));
        if let Some(obj) = opts.as_object_mut() {
            obj.insert("custom".into(), Value::String(String::new()));
        }
        let ok = infinite_core::engine::set_options(opts).await.is_ok();
        let saved = infinite_core::engine::get_options().unwrap_or_else(|_| json!({}));
        let active_proxy = infinite_core::engine::get_mode()
            .ok()
            .and_then(|v| v.as_str().map(|s| s == "PROXY"))
            .unwrap_or(false);
        if ok && active_proxy {
            let _ = infinite_core::engine::switch_mode("PROXY".into()).await;
        }
        send_wake(
            &tx,
            &waker,
            WorkerMsg::OptionsSaved {
                auto_rotate: saved["auto"].as_bool().unwrap_or(true),
                fast_rotate: saved["fast"].as_bool().unwrap_or(false),
                attempts: saved["attempts"].as_i64().unwrap_or(20),
                country: saved["country"].as_str().unwrap_or("").to_string(),
                custom: String::new(),
                rotate_url: saved["rotateUrl"].as_str().unwrap_or("").to_string(),
                socks: saved["socks"].as_str().unwrap_or("").to_string(),
                chain: saved["chain"].as_str().unwrap_or("").to_string(),
                vpn_locations: saved["vpnLocations"].as_str().unwrap_or("").to_string(),
                warp_engine: saved["warpEngine"].as_str().unwrap_or("auto").to_string(),
                burned: saved["burned"].as_u64().unwrap_or(0) as usize,
                message: "Cleared custom list. Proxy uses the free list.".into(),
                ok,
            },
        );
    });
}

pub fn spawn_providers_login(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>) {
    infinite_core::watch::runtime().spawn(async move {
        let res = infinite_core::providers::deepai_login().await;
        let status = infinite_core::providers::provider_status().await.unwrap_or(Value::Null);
        let (ok, message) = match res {
            Ok(v) => (
                v["ok"].as_bool().unwrap_or(false),
                v["message"].as_str().unwrap_or("DeepAI sign-in finished.").to_string(),
            ),
            Err(e) => (false, e),
        };
        send_wake(
            &tx,
            &waker,
            WorkerMsg::ProvidersResult {
                ok,
                message,
                provider_status: status,
            },
        );
    });
}

pub fn spawn_providers_save(
    tx: mpsc::Sender<WorkerMsg>,
    waker: Option<Waker>,
    deepai_key: String,
    omniroute_url: String,
    omniroute_key: String,
) {
    infinite_core::watch::runtime().spawn(async move {
        let res = infinite_core::providers::save_providers(deepai_key, omniroute_url, omniroute_key, true).await;
        let status = infinite_core::providers::provider_status().await.unwrap_or(Value::Null);
        let (ok, message) = match res {
            Ok(v) => (
                v["ok"].as_bool().unwrap_or(true),
                v["message"].as_str().unwrap_or("Providers saved.").to_string(),
            ),
            Err(e) => (false, e),
        };
        send_wake(
            &tx,
            &waker,
            WorkerMsg::ProvidersResult {
                ok,
                message,
                provider_status: status,
            },
        );
    });
}

pub fn spawn_restore_defaults(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>) {
    infinite_core::watch::runtime().spawn(async move {
        let mut opts = infinite_core::engine::get_options().unwrap_or_else(|_| json!({}));
        if let Some(obj) = opts.as_object_mut() {
            obj.insert("auto".into(), Value::Bool(true));
            obj.insert("fast".into(), Value::Bool(false));
            obj.insert("country".into(), Value::String(String::new()));
            obj.insert("custom".into(), Value::String(String::new()));
        }
        let ok = infinite_core::engine::set_options(opts).await.is_ok();
        let saved = infinite_core::engine::get_options().unwrap_or_else(|_| json!({}));
        send_wake(
            &tx,
            &waker,
            WorkerMsg::OptionsSaved {
                auto_rotate: saved["auto"].as_bool().unwrap_or(true),
                fast_rotate: saved["fast"].as_bool().unwrap_or(false),
                attempts: saved["attempts"].as_i64().unwrap_or(20),
                country: saved["country"].as_str().unwrap_or("").to_string(),
                custom: saved["custom"].as_str().unwrap_or("").to_string(),
                rotate_url: saved["rotateUrl"].as_str().unwrap_or("").to_string(),
                socks: saved["socks"].as_str().unwrap_or("").to_string(),
                chain: saved["chain"].as_str().unwrap_or("").to_string(),
                vpn_locations: saved["vpnLocations"].as_str().unwrap_or("").to_string(),
                warp_engine: saved["warpEngine"].as_str().unwrap_or("auto").to_string(),
                burned: saved["burned"].as_u64().unwrap_or(0) as usize,
                message: "Defaults restored: free proxy list, Auto-rotate on, theme colors.".into(),
                ok,
            },
        );
    });
}

pub fn spawn_dictate(tx: mpsc::Sender<WorkerMsg>, waker: Option<Waker>) {
    std::thread::Builder::new()
        .name("infinite-dictate".into())
        .spawn(move || {
            let (ok, message) = match infinite_core::dictate::voice_typing() {
                Ok(v) => (
                    v["ok"].as_bool().unwrap_or(false),
                    v["message"].as_str().unwrap_or("").to_string(),
                ),
                Err(e) => (false, e),
            };
            send_wake(&tx, &waker, WorkerMsg::DictateResult { ok, message });
        })
        .ok();
}

#[cfg(test)]
mod look_tests {
    use super::*;

    fn with_state(contents: Option<&str>) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!("oc-look-{}-{}", std::process::id(), contents.map(str::len).unwrap_or(0)));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).expect("temp state dir");
        if let Some(text) = contents {
            std::fs::write(root.join("infinite-look.json"), text).expect("write look file");
        }
        infinite_core::host::set_host_paths(infinite_core::host::HostPaths {
            state_dir: Some(root.clone()),
            ..Default::default()
        });
        root
    }

    #[test]
    fn settings_window_defaults_bigger_and_keeps_a_chosen_size() {
        // No file at all: the bigger default.
        let root = with_state(None);
        let fresh = load_look();
        assert_eq!(fresh.modal_w, DEFAULT_MODAL_W);
        assert_eq!(fresh.modal_h, DEFAULT_MODAL_H);
        assert!(DEFAULT_MODAL_W > LEGACY_MODAL_W[1] && DEFAULT_MODAL_H > LEGACY_MODAL_H[1]);

        // The size this window shipped with before counts as untouched, so the bigger default wins.
        std::fs::write(root.join("infinite-look.json"), r#"{"modalW":720,"modalH":640}"#).expect("legacy file");
        let legacy = load_look();
        assert_eq!(legacy.modal_w, DEFAULT_MODAL_W);
        assert_eq!(legacy.modal_h, DEFAULT_MODAL_H);

        // A size the person actually chose is kept.
        std::fs::write(root.join("infinite-look.json"), r#"{"modalW":880,"modalH":700}"#).expect("chosen file");
        let chosen = load_look();
        assert_eq!(chosen.modal_w, 880.0);
        assert_eq!(chosen.modal_h, 700.0);

        let _ = std::fs::remove_dir_all(&root);
    }
}
