//! 极空间音乐（ZSpace zconnect.cn）的原生 HTTP 通道。
//!
//! 极空间 NAS 业务接口（`/zmusic/api/v2/*`）与 `/transcode/audio/play` 要求
//! 请求头带完整的 `Cookie`（token、zenithtoken、nas_id、device_id 等），
//! 而极空间网关同样不返回业务接口的 CORS 头，浏览器侧无法直接设置 Cookie。
//! 桌面端（Tauri）统一走这里由 reqwest 原样透传 Cookie，并关闭自动重定向，
//! 避免未登录时 302 被跟随成 SPA HTML 后前端难以定位原因。

use std::collections::HashMap;
use std::time::Duration;

use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZspaceHttpResponse {
    pub status: u16,
    pub body: String,
    pub content_type: String,
    pub location: Option<String>,
}

/// 发一个极空间网关请求。
///
/// - `headers` 由前端拼好（含 `Cookie: token=…; zenithtoken=…; nas_id=…`），原样透传
/// - `body` 是已经序列化好的 `application/x-www-form-urlencoded` 字符串
/// - 不跟随重定向：3xx 原样返回给前端处理
#[tauri::command]
pub async fn zspace_request(
    method: String,
    url: String,
    headers: HashMap<String, String>,
    body: Option<String>,
) -> Result<ZspaceHttpResponse, String> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败：{e}"))?;

    let parsed = reqwest::Method::from_bytes(method.to_uppercase().as_bytes())
        .map_err(|e| format!("不支持的请求方法 {method}：{e}"))?;

    let mut request = client.request(parsed, url.as_str());
    for (name, value) in headers.iter() {
        if value.is_empty() {
            continue;
        }
        request = request.header(name.as_str(), value.as_str());
    }
    if let Some(payload) = body {
        request = request.body(payload);
    }

    let response = request
        .send()
        .await
        .map_err(|e| format!("请求 {url} 失败：{e}"))?;

    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let location = response
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let body = response
        .text()
        .await
        .map_err(|e| format!("读取 {url} 响应失败：{e}"))?;

    Ok(ZspaceHttpResponse {
        status,
        body,
        content_type,
        location,
    })
}
