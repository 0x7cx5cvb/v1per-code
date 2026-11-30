//! The Rust port of `route64.ts`.

#![forbid(unsafe_code)]

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

const TUNNEL: &str = "route64";
const WIREGUARD_EXE: &str = r"C:\Program Files\WireGuard\wireguard.exe";

fn state_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("XDG_STATE_HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let home = std::env::var_os("USERPROFILE")
                .or_else(|| std::env::var_os("HOME"))
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("."));
            if cfg!(target_os = "windows") {
                home.join("AppData").join("Local")
            } else {
                home.join(".local").join("state")
            }
        });
    base.join("opencode-infinite").join("route64")
}

fn conf_file() -> PathBuf {
    state_dir().join("route64.conf")
}

fn on_path(name: &str) -> String {
    if let Ok(path_env) = std::env::var("PATH") {
        for entry in std::env::split_paths(&path_env) {
            let candidate = entry.join(name);
            if candidate.exists() {
                return candidate.to_string_lossy().into_owned();
            }
        }
    }
    name.to_string()
}

fn run_cmd(exe: &str, args: &[&str], timeout_ms: u64) -> (bool, String) {
    let mut cmd = Command::new(exe);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(0x0800_0000);

    let Ok(mut child) = cmd.spawn() else {
        return (false, String::new());
    };
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let ok = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st.success(),
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(25));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    let mut out = String::new();
    if let Some(mut s) = child.stdout.take() {
        let _ = s.read_to_string(&mut out);
    }
    if let Some(mut s) = child.stderr.take() {
        let _ = s.read_to_string(&mut out);
    }
    (ok, out)
}

fn elevated(exe: &str, args: &[&str], timeout_ms: u64) -> (bool, String) {
    if cfg!(target_os = "windows") {
        return run_cmd(exe, args, timeout_ms);
    }
    let mut sudo_args = vec!["-n", exe];
    sudo_args.extend_from_slice(args);
    let direct = run_cmd("sudo", &sudo_args, timeout_ms);
    if direct.0 || !cfg!(target_os = "linux") || !Path::new(&on_path("pkexec")).exists() {
        return direct;
    }
    let mut pk_args = vec![exe];
    pk_args.extend_from_slice(args);
    run_cmd("pkexec", &pk_args, timeout_ms)
}

/// Port of `importRoute64` (`route64.ts:55`).
pub async fn import_route64(text: String) -> Result<serde_json::Value, String> {
    let parsed = crate::wireguard_conf::parse_wire_guard_conf(text.clone())?;
    if !parsed["ok"].as_bool().unwrap_or(false) {
        let msgs: Vec<String> = parsed["errors"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_str().map(ToOwned::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        return Ok(serde_json::json!({ "ok": false, "message": msgs.join("; ") }));
    }
    let dir = state_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = conf_file();
    std::fs::write(&file, text).map_err(|e| e.to_string())?;
    if cfg!(target_os = "windows") {
        let user = std::env::var("USERNAME").unwrap_or_else(|_| "Administrator".to_string());
        let grant = format!("{user}:F");
        let fstr = file.to_string_lossy().into_owned();
        run_cmd(
            "icacls",
            &[&fstr, "/inheritance:r", "/grant:r", &grant],
            30_000,
        );
    }
    let endpoint = parsed["conf"]["peers"][0]["endpoint"]
        .as_str()
        .unwrap_or("")
        .to_string();
    Ok(serde_json::json!({
        "ok": true,
        "message": format!("route64 config saved (endpoint {endpoint})"),
        "endpoint": endpoint,
    }))
}

/// Port of `route64Status` (`route64.ts:71`).
pub async fn route64_status() -> Result<serde_json::Value, String> {
    let file = conf_file();
    let imported = std::fs::metadata(&file).is_ok();
    let mut endpoint: Option<String> = None;
    if imported
        && let Ok(text) = std::fs::read_to_string(&file)
        && let Ok(parsed) = crate::wireguard_conf::parse_wire_guard_conf(text)
        && parsed["ok"].as_bool().unwrap_or(false)
    {
        endpoint = parsed["conf"]["peers"][0]["endpoint"]
            .as_str()
            .map(ToOwned::to_owned);
    }
    let (ok, out) = if cfg!(target_os = "windows") {
        let svc = format!("WireGuardTunnel${TUNNEL}");
        run_cmd("sc", &["query", &svc], 30_000)
    } else if cfg!(target_os = "macos") {
        run_cmd("ifconfig", &[TUNNEL], 30_000)
    } else {
        run_cmd("ip", &["link", "show", TUNNEL], 30_000)
    };
    let up = if cfg!(target_os = "windows") {
        ok && out.contains("RUNNING")
    } else {
        ok
    };
    let mut res = serde_json::Map::new();
    res.insert("imported".into(), serde_json::Value::Bool(imported));
    if let Some(ep) = endpoint {
        res.insert("endpoint".into(), serde_json::Value::String(ep));
    }
    res.insert("up".into(), serde_json::Value::Bool(up));
    Ok(serde_json::Value::Object(res))
}

/// Port of `bringUpRoute64` (`route64.ts:93`).
pub async fn bring_up_route64() -> Result<serde_json::Value, String> {
    let file = conf_file();
    if std::fs::metadata(&file).is_err() {
        return Ok(serde_json::json!({ "ok": false, "message": "Import a route64 .conf first." }));
    }
    let wg_tool = if cfg!(target_os = "windows") {
        WIREGUARD_EXE.to_string()
    } else {
        on_path("wg-quick")
    };
    if std::fs::metadata(&wg_tool).is_err() {
        let msg = if cfg!(target_os = "windows") {
            "WireGuard is not installed. Install it first (the app asks before doing so)."
        } else {
            "WireGuard tools are not installed. Install wireguard-tools (wg-quick) first."
        };
        return Ok(serde_json::json!({ "ok": false, "message": msg }));
    }
    let fstr = file.to_string_lossy().into_owned();
    let (ok, _) = if cfg!(target_os = "windows") {
        let ps_cmd = format!(
            "Start-Process -FilePath '{WIREGUARD_EXE}' -ArgumentList '/installtunnelservice','{fstr}' -Verb RunAs -Wait"
        );
        run_cmd("powershell", &["-NoProfile", "-Command", &ps_cmd], 120_000)
    } else {
        elevated(&wg_tool, &["up", &fstr], 120_000)
    };
    if !ok {
        return Ok(serde_json::json!({
            "ok": false,
            "message": "The tunnel was not started (permission was refused or WireGuard failed)."
        }));
    }
    let status = route64_status().await?;
    if status["up"].as_bool().unwrap_or(false) {
        Ok(serde_json::json!({ "ok": true, "message": "route64 tunnel is up." }))
    } else {
        Ok(
            serde_json::json!({ "ok": false, "message": "WireGuard ran but the tunnel service is not RUNNING." }),
        )
    }
}

/// Port of `bringDownRoute64` (`route64.ts:120`).
pub async fn bring_down_route64() -> Result<serde_json::Value, String> {
    if !route64_status().await?["up"].as_bool().unwrap_or(false) {
        return Ok(serde_json::json!({ "ok": true, "message": "route64 tunnel is already down." }));
    }
    let fstr = conf_file().to_string_lossy().into_owned();
    let (ok, _) = if cfg!(target_os = "windows") {
        let ps_cmd = format!(
            "Start-Process -FilePath '{WIREGUARD_EXE}' -ArgumentList '/uninstalltunnelservice','{TUNNEL}' -Verb RunAs -Wait"
        );
        run_cmd("powershell", &["-NoProfile", "-Command", &ps_cmd], 120_000)
    } else {
        elevated(&on_path("wg-quick"), &["down", &fstr], 120_000)
    };
    if !ok {
        return Ok(
            serde_json::json!({ "ok": false, "message": "The tunnel was not stopped (permission was refused)." }),
        );
    }
    if route64_status().await?["up"].as_bool().unwrap_or(false) {
        Ok(serde_json::json!({ "ok": false, "message": "route64 tunnel is still up." }))
    } else {
        Ok(serde_json::json!({ "ok": true, "message": "route64 tunnel is down." }))
    }
}

/// Port of `removeRoute64` (`route64.ts:140`).
pub async fn remove_route64() -> Result<serde_json::Value, String> {
    let _ = std::fs::remove_file(conf_file());
    Ok(serde_json::json!({ "ok": true, "message": "route64 config removed." }))
}

#[cfg(test)]
mod tests {
    use super::route64_status;

    #[test]
    fn status_returns_valid_shape() {
        let status = futures::executor::block_on(route64_status()).unwrap();
        assert!(status.get("imported").is_some());
        assert!(status.get("up").is_some());
    }
}
