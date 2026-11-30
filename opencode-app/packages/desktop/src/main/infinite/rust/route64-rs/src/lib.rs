//! JS bindings for `route64.ts`: generated from the signatures in `port.rs` by rust-anything.
//! Regenerate with `rust-anything refresh` after changing them.

use napi_derive::napi;

pub mod js;
pub mod port;

fn panic_message(payload: &(dyn std::any::Any + Send)) -> String {
    payload
        .downcast_ref::<&str>()
        .map(|s| (*s).to_string())
        .or_else(|| payload.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "unknown panic".into())
}

#[allow(dead_code)]
fn run<T>(f: impl FnOnce() -> Result<T, String>) -> napi::Result<T> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
        Ok(result) => result.map_err(napi::Error::from_reason),
        Err(payload) => Err(napi::Error::from_reason(format!(
            "Rust panic: {}",
            panic_message(&*payload)
        ))),
    }
}

#[allow(dead_code)]
async fn run_async<T>(f: impl std::future::Future<Output = Result<T, String>>) -> napi::Result<T> {
    use futures::FutureExt as _;
    match std::panic::AssertUnwindSafe(f).catch_unwind().await {
        Ok(result) => result.map_err(napi::Error::from_reason),
        Err(payload) => Err(napi::Error::from_reason(format!(
            "Rust panic: {}",
            panic_message(&*payload)
        ))),
    }
}

/// `importRoute64`.
#[napi(js_name = "importRoute64")]
pub async fn import_route64(text: String) -> napi::Result<String> {
    run_async(async move {
        let out = port::import_route64(text).await?;
        crate::js::to_json(&out)
    })
    .await
}

/// `route64Status`.
#[napi(js_name = "route64Status")]
pub async fn route64_status() -> napi::Result<String> {
    run_async(async move {
        let out = port::route64_status().await?;
        crate::js::to_json(&out)
    })
    .await
}

/// `bringUpRoute64`.
#[napi(js_name = "bringUpRoute64")]
pub async fn bring_up_route64() -> napi::Result<String> {
    run_async(async move {
        let out = port::bring_up_route64().await?;
        crate::js::to_json(&out)
    })
    .await
}

/// `bringDownRoute64`.
#[napi(js_name = "bringDownRoute64")]
pub async fn bring_down_route64() -> napi::Result<String> {
    run_async(async move {
        let out = port::bring_down_route64().await?;
        crate::js::to_json(&out)
    })
    .await
}

/// `removeRoute64`.
#[napi(js_name = "removeRoute64")]
pub async fn remove_route64() -> napi::Result<String> {
    run_async(async move {
        let out = port::remove_route64().await?;
        crate::js::to_json(&out)
    })
    .await
}
