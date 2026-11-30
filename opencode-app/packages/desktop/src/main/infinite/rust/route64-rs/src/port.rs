//! Thin N-API adapter for `infinite-core::route64` (shared with Rune).

#![forbid(unsafe_code)]

use serde_json::Value;

pub async fn import_route64(text: String) -> Result<Value, String> {
    infinite_core::route64::import_route64(text).await
}

pub async fn route64_status() -> Result<Value, String> {
    infinite_core::route64::route64_status().await
}

pub async fn bring_up_route64() -> Result<Value, String> {
    infinite_core::route64::bring_up_route64().await
}

pub async fn bring_down_route64() -> Result<Value, String> {
    infinite_core::route64::bring_down_route64().await
}

pub async fn remove_route64() -> Result<Value, String> {
    infinite_core::route64::remove_route64().await
}
