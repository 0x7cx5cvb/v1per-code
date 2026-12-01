// "Reset limit" end to end: the session goes aside, the IP is renewed, and the session can come back.
// Runs on throwaway host dirs so the real auth.json is never read, moved, or replaced.
//
// `cargo run -p infinite-core --example reset`

use infinite_core::host::HostPaths;
use std::path::{Path, PathBuf};

fn field(v: &serde_json::Value, key: &str) -> String {
    v.get(key)
        .map(|x| match x.as_str() {
            Some(s) => s.to_string(),
            None => x.to_string(),
        })
        .unwrap_or_default()
}

/// Newest `auth.json` under `<state>/backup/auth/<ts>/`.
fn newest_backup(state: &Path) -> Option<PathBuf> {
    let mut dirs: Vec<_> = std::fs::read_dir(state.join("backup").join("auth"))
        .ok()?
        .flatten()
        .map(|e| e.path())
        .collect();
    dirs.sort();
    dirs.pop().map(|d| d.join("auth.json"))
}

fn main() {
    let root: PathBuf = std::env::temp_dir().join("oc-reset-probe");
    let data = root.join("data");
    let state = root.join("state");
    let user = root.join("user");
    let _ = std::fs::remove_dir_all(&root);
    for dir in [&data, &state, &user] {
        std::fs::create_dir_all(dir).expect("temp dir");
    }
    infinite_core::host::set_host_paths(HostPaths {
        user_data_dir: Some(user),
        state_dir: Some(state.clone()),
        data_dir: Some(data.clone()),
        ..Default::default()
    });

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("runtime");
    rt.block_on(async move {
        let auth = data.join("auth.json");
        let marker = "{\"probe\":\"reset\"}";

        for mode in ["TOR", "WARP", "PROXY", "ROUTE64"] {
            std::fs::write(&auth, marker).expect("seed auth.json");
            let switched = infinite_core::engine::switch_mode(mode.into())
                .await
                .unwrap_or_else(|e| serde_json::json!({ "ok": false, "message": e }));
            let started = std::time::Instant::now();
            let reset = infinite_core::engine::reset_limit()
                .await
                .unwrap_or_else(|e| serde_json::json!({ "ok": false, "message": e }));
            let ms = started.elapsed().as_millis();
            let backup = newest_backup(&state);
            let backup_ok = backup
                .as_ref()
                .map(|p| std::fs::read_to_string(p).ok().as_deref() == Some(marker))
                .unwrap_or(false);
            println!(
                "{mode:<7} connected={} reset={} {} ms  archived={} file_gone={} backup_ok={} ip={}",
                field(&switched, "ok"),
                field(&reset, "ok"),
                ms,
                field(&reset, "archived"),
                !auth.exists(),
                backup_ok,
                field(&reset, "ip"),
            );
            println!("        message: {}", field(&reset, "message"));

            // A second press with no session left must not invent one.
            let again = infinite_core::engine::reset_limit()
                .await
                .unwrap_or_else(|e| serde_json::json!({ "ok": false, "message": e }));
            let restored = infinite_core::engine::restore_session()
                .await
                .unwrap_or_else(|e| serde_json::json!({ "ok": false, "message": e }));
            let restored_ok = std::fs::read_to_string(&auth).ok().as_deref() == Some(marker);
            println!(
                "        again: {}  restore: {}  auth_back={}",
                field(&again, "message"),
                field(&restored, "ok"),
                restored_ok,
            );
        }

        let none = infinite_core::engine::switch_mode("NONE".into()).await;
        println!(
            "cleanup {}",
            none.map(|v| field(&v, "message")).unwrap_or_default()
        );
    });
}
