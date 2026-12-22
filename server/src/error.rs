//! API errors. Every error is a small JSON body with a stable machine code.
//! Internal details are logged (without secrets) and never sent to the client.

use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::json;

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    #[error("bad request: {0}")]
    BadRequest(&'static str),
    #[error("unauthorized")]
    Unauthorized,
    #[error("forbidden: {0}")]
    Forbidden(&'static str),
    /// Uniform "not found" — also used where the truth (blocked, hidden) must not leak.
    #[error("not found")]
    NotFound,
    #[error("conflict: {0}")]
    Conflict(&'static str),
    /// The recipient's device list changed: re-encrypt for `0` and send again.
    #[error("device mismatch")]
    DeviceMismatch(Vec<i32>),
    #[error("rate limited")]
    RateLimited { retry_after_secs: u64 },
    /// A feature this server isn't set up for, or an upstream that failed (503).
    #[error("unavailable: {0}")]
    Unavailable(&'static str),
    #[error("internal: {0}")]
    Internal(String),
}

pub type ApiResult<T> = Result<T, ApiError>;

impl From<sqlx::Error> for ApiError {
    fn from(e: sqlx::Error) -> Self {
        ApiError::Internal(format!("db: {e}"))
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, code) = match &self {
            ApiError::BadRequest(c) => (StatusCode::BAD_REQUEST, *c),
            ApiError::Unauthorized => (StatusCode::UNAUTHORIZED, "unauthorized"),
            ApiError::Forbidden(c) => (StatusCode::FORBIDDEN, *c),
            ApiError::NotFound => (StatusCode::NOT_FOUND, "not_found"),
            ApiError::Conflict(c) => (StatusCode::CONFLICT, *c),
            ApiError::DeviceMismatch(_) => (StatusCode::CONFLICT, "device_mismatch"),
            ApiError::RateLimited { .. } => (StatusCode::TOO_MANY_REQUESTS, "rate_limited"),
            ApiError::Unavailable(c) => (StatusCode::SERVICE_UNAVAILABLE, *c),
            ApiError::Internal(msg) => {
                tracing::error!(error = %msg, "internal error");
                (StatusCode::INTERNAL_SERVER_ERROR, "internal")
            }
        };
        let mut body = json!({ "error": code });
        if let ApiError::DeviceMismatch(devices) = &self {
            body["devices"] = json!(devices);
        }
        let retry = if let ApiError::RateLimited { retry_after_secs } = self {
            body["retry_after"] = json!(retry_after_secs);
            Some(retry_after_secs)
        } else {
            None
        };
        let mut res = (status, axum::Json(body)).into_response();
        if let Some(secs) = retry
            && let Ok(v) = HeaderValue::from_str(&secs.to_string())
        {
            res.headers_mut().insert(header::RETRY_AFTER, v);
        }
        res
    }
}
