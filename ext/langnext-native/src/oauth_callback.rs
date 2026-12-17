//! Loopback OAuth authorization-code callback for the desktop Google Drive flow.
//!
//! The listener binds to an OS-assigned 127.0.0.1 port, accepts one valid result and never
//! logs or echoes the callback URL or its query parameters.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use nsh_core::prelude::*;

const MAX_REQUEST_BYTES: usize = 8 * 1024;
const MAX_WAIT_MS: u32 = 5 * 60 * 1000;
const MAX_TIMEOUT: Duration = Duration::from_millis(MAX_WAIT_MS as u64);

#[derive(JsObject)]
pub struct OAuthClient {
    pub client_id: String,
    pub client_secret: String,
}

#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct OAuthCallbackStart {
    pub handle: u64,
    pub redirect_uri: String,
}

#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct OAuthCallbackOutcome {
    pub status: String,
    pub code: Option<String>,
}

struct Pending {
    listener: TcpListener,
    state: String,
    cancelled: Arc<AtomicBool>,
}

static NEXT_HANDLE: AtomicU64 = AtomicU64::new(1);
static PENDING: OnceLock<Mutex<HashMap<u64, Pending>>> = OnceLock::new();

fn pending() -> &'static Mutex<HashMap<u64, Pending>> {
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cleanup(handle: u64) {
    if let Ok(mut map) = pending().lock() {
        map.remove(&handle);
    }
}

fn outcome(status: &str, code: Option<String>) -> OAuthCallbackOutcome {
    OAuthCallbackOutcome {
        status: status.to_owned(),
        code,
    }
}

fn start_callback(state: &str) -> Result<OAuthCallbackStart, String> {
    if state.trim().is_empty() {
        return Err("invalid_state".to_owned());
    }
    let listener =
        TcpListener::bind(("127.0.0.1", 0)).map_err(|_| "callback_unavailable".to_owned())?;
    let port = listener
        .local_addr()
        .map_err(|_| "callback_unavailable".to_owned())?
        .port();
    let handle = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
    pending().lock().expect("callback map").insert(
        handle,
        Pending {
            listener,
            state: state.to_owned(),
            cancelled: Arc::new(AtomicBool::new(false)),
        },
    );
    Ok(OAuthCallbackStart {
        handle,
        redirect_uri: format!("http://127.0.0.1:{port}/callback"),
    })
}

fn percent_decode(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len() {
                return None;
            }
            let hi = (bytes[index + 1] as char).to_digit(16)?;
            let lo = (bytes[index + 2] as char).to_digit(16)?;
            out.push((hi * 16 + lo) as u8);
            index += 3;
        } else if bytes[index] == b'+' {
            out.push(b' ');
            index += 1;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn write_response(stream: &mut TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

const DONE_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Langnext</title><p>Google Drive connection is complete. You can close this window.</p>";
const DENIED_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Langnext</title><p>Google Drive connection was cancelled. You can close this window.</p>";
const BAD_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Langnext</title><p>The sign-in response was not valid. Return to Langnext and try again.</p>";

enum ConnectionOutcome {
    Continue,
    Final(OAuthCallbackOutcome),
}

fn handle_connection(mut stream: TcpStream, expected_state: &str, port: u16) -> ConnectionOutcome {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    let mut too_large = false;
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => {
                buffer.extend_from_slice(&chunk[..count]);
                if buffer.len() > MAX_REQUEST_BYTES {
                    too_large = true;
                    break;
                }
                if buffer.windows(4).any(|window| window == b"\r\n\r\n") {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    if too_large {
        write_response(&mut stream, "431 Request Header Fields Too Large", BAD_PAGE);
        return ConnectionOutcome::Continue;
    }
    let text = String::from_utf8_lossy(&buffer);
    let Some(header_end) = text.find("\r\n\r\n") else {
        write_response(&mut stream, "400 Bad Request", BAD_PAGE);
        return ConnectionOutcome::Continue;
    };
    let head = &text[..header_end];
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut request_parts = request_line.split_whitespace();
    let method = request_parts.next().unwrap_or("");
    let target = request_parts.next().unwrap_or("");
    let version = request_parts.next().unwrap_or("");
    if method != "GET" || !version.eq_ignore_ascii_case("HTTP/1.1") {
        write_response(&mut stream, "405 Method Not Allowed", BAD_PAGE);
        return ConnectionOutcome::Continue;
    }
    let mut host_ok = false;
    for line in lines {
        if let Some((name, value)) = line.split_once(':')
            && name.trim().eq_ignore_ascii_case("host")
        {
            host_ok = value.trim() == format!("127.0.0.1:{port}");
        }
    }
    if !host_ok {
        write_response(&mut stream, "400 Bad Request", BAD_PAGE);
        return ConnectionOutcome::Continue;
    }
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    if path != "/callback" {
        write_response(&mut stream, "404 Not Found", BAD_PAGE);
        return ConnectionOutcome::Continue;
    }
    if query.is_empty() {
        write_response(&mut stream, "400 Bad Request", BAD_PAGE);
        return ConnectionOutcome::Continue;
    }
    let mut pairs: Vec<(String, String)> = Vec::new();
    for part in query.split('&') {
        let Some((name, value)) = part.split_once('=') else {
            write_response(&mut stream, "400 Bad Request", BAD_PAGE);
            return ConnectionOutcome::Continue;
        };
        let Some(name) = percent_decode(name) else {
            write_response(&mut stream, "400 Bad Request", BAD_PAGE);
            return ConnectionOutcome::Continue;
        };
        let Some(value) = percent_decode(value) else {
            write_response(&mut stream, "400 Bad Request", BAD_PAGE);
            return ConnectionOutcome::Continue;
        };
        if pairs.iter().any(|(existing, _)| existing == &name) {
            write_response(&mut stream, "400 Bad Request", BAD_PAGE);
            return ConnectionOutcome::Continue;
        }
        pairs.push((name, value));
    }
    let param = |name: &str| {
        pairs
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value)
    };
    if param("state").map(String::as_str) != Some(expected_state) {
        write_response(&mut stream, "400 Bad Request", BAD_PAGE);
        return ConnectionOutcome::Final(outcome("invalid_state", None));
    }
    if let Some(error) = param("error") {
        let denied = error == "access_denied";
        write_response(
            &mut stream,
            if denied { "200 OK" } else { "400 Bad Request" },
            if denied { DENIED_PAGE } else { BAD_PAGE },
        );
        return ConnectionOutcome::Final(outcome(if denied { "denied" } else { "error" }, None));
    }
    let Some(code) = param("code").filter(|code| !code.is_empty()) else {
        write_response(&mut stream, "400 Bad Request", BAD_PAGE);
        return ConnectionOutcome::Continue;
    };
    write_response(&mut stream, "200 OK", DONE_PAGE);
    ConnectionOutcome::Final(outcome("ok", Some(code.to_owned())))
}

fn wait_callback(handle: u64, timeout_ms: u32) -> Result<OAuthCallbackOutcome, String> {
    let (listener, state, cancelled, port) = {
        let map = pending().lock().map_err(|_| "callback_failed".to_owned())?;
        let entry = map
            .get(&handle)
            .ok_or_else(|| "callback_unknown".to_owned())?;
        (
            entry
                .listener
                .try_clone()
                .map_err(|_| "callback_failed".to_owned())?,
            entry.state.clone(),
            entry.cancelled.clone(),
            entry
                .listener
                .local_addr()
                .map_err(|_| "callback_failed".to_owned())?
                .port(),
        )
    };
    listener
        .set_nonblocking(true)
        .map_err(|_| "callback_failed".to_owned())?;
    let timeout = Duration::from_millis(timeout_ms.min(MAX_WAIT_MS) as u64).min(MAX_TIMEOUT);
    let deadline = Instant::now() + timeout;
    loop {
        if cancelled.load(Ordering::Relaxed) {
            cleanup(handle);
            return Ok(outcome("cancelled", None));
        }
        if Instant::now() >= deadline {
            cleanup(handle);
            return Ok(outcome("timeout", None));
        }
        match listener.accept() {
            Ok((stream, _)) => {
                if let ConnectionOutcome::Final(result) = handle_connection(stream, &state, port) {
                    cleanup(handle);
                    return Ok(result);
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(5));
            }
            Err(_) => {
                cleanup(handle);
                return Err("callback_failed".to_owned());
            }
        }
    }
}

/// Native OAuth loopback callback listener. It only returns an authorization code to the
/// caller; the code exchange is performed by the TS service through the reviewed HTTP seam.
#[module]
pub struct OAuthCallbackNative;

#[module]
impl OAuthCallbackNative {
    /// Only enable Drive when the build includes both desktop OAuth parameters.
    pub fn oauth_client() -> Option<OAuthClient> {
        let client_id = option_env!("LANGNEXT_GOOGLE_CLIENT_ID")?.trim();
        let client_secret = option_env!("LANGNEXT_GOOGLE_CLIENT_SECRET")?.trim();
        if client_id.is_empty() || client_secret.is_empty() {
            return None;
        }
        Some(OAuthClient {
            client_id: client_id.to_owned(),
            client_secret: client_secret.to_owned(),
        })
    }

    /// Starts a loopback listener bound to an OS-assigned 127.0.0.1 port for one state.
    pub async fn start_oauth_callback(state: String) -> Result<OAuthCallbackStart, String> {
        let directory = start_callback(&state)?;
        Ok(directory)
    }

    /// Waits for one matching code or denial, bounded to five minutes and cancellable.
    pub async fn wait_oauth_callback(
        handle: u64,
        timeout_ms: u32,
    ) -> Result<OAuthCallbackOutcome, String> {
        blocking(move || wait_callback(handle, timeout_ms))
            .await
            .map_err(|_| "callback_failed".to_owned())?
    }

    /// Marks a pending callback listener cancelled; returns whether the handle existed.
    pub async fn cancel_oauth_callback(handle: u64) -> bool {
        let Ok(map) = pending().lock() else {
            return false;
        };
        match map.get(&handle) {
            Some(entry) => {
                entry.cancelled.store(true, Ordering::Relaxed);
                true
            }
            None => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn send(port: u16, request: impl AsRef<str>) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let _ = stream.write_all(request.as_ref().as_bytes());
        let mut response = String::new();
        let _ = stream.read_to_string(&mut response);
        response
    }

    fn port_of(redirect: &str) -> u16 {
        redirect
            .strip_prefix("http://127.0.0.1:")
            .unwrap()
            .split('/')
            .next()
            .unwrap()
            .parse()
            .unwrap()
    }

    #[test]
    fn accepts_one_valid_code_and_never_echoes_it() {
        let started = start_callback("expected-state-123").unwrap();
        let port = port_of(&started.redirect_uri);
        let handle = started.handle;
        let client = std::thread::spawn(move || {
            send(
                port,
                format!(
                    "GET /callback?code=secret-code%2Fvalue&state=expected-state-123 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
                ),
            )
        });
        let result = wait_callback(handle, 3000).unwrap();
        let response = client.join().unwrap();
        assert_eq!(result.status, "ok");
        assert_eq!(result.code.as_deref(), Some("secret-code/value"));
        assert!(response.starts_with("HTTP/1.1 200 OK"));
        assert!(!response.contains("secret-code"));
        assert!(!response.contains("expected-state-123"));
        assert_eq!(wait_callback(handle, 50).unwrap_err(), "callback_unknown");
    }

    #[test]
    fn rejects_wrong_state_duplicate_parameters_and_denial_without_a_code() {
        let started = start_callback("state-abc").unwrap();
        let port = port_of(&started.redirect_uri);
        let handle = started.handle;
        let client = std::thread::spawn(move || {
            send(
                port,
                format!(
                    "GET /callback?code=leak&state=wrong HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
                ),
            )
        });
        let outcome = wait_callback(handle, 3000).unwrap();
        let response = client.join().unwrap();
        assert_eq!(outcome.status, "invalid_state");
        assert_eq!(outcome.code, None);
        assert!(!response.contains("leak"));

        let started = start_callback("state-denied").unwrap();
        let port = port_of(&started.redirect_uri);
        let client = std::thread::spawn(move || {
            send(
                port,
                format!(
                    "GET /callback?error=access_denied&state=state-denied HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
                ),
            )
        });
        let denied = wait_callback(started.handle, 3000).unwrap();
        let _ = client.join().unwrap();
        assert_eq!(denied.status, "denied");
        assert_eq!(denied.code, None);

        let started = start_callback("state-dupe").unwrap();
        let port = port_of(&started.redirect_uri);
        let handle = started.handle;
        let client = std::thread::spawn(move || {
            let _ = send(
                port,
                format!(
                    "GET /callback?state=state-dupe&state=state-dupe HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
                ),
            );
            send(
                port,
                format!(
                    "GET /callback?code=good&state=state-dupe HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
                ),
            )
        });
        let outcome = wait_callback(handle, 3000).unwrap();
        let _ = client.join().unwrap();
        assert_eq!(outcome.status, "ok");
        assert_eq!(outcome.code.as_deref(), Some("good"));
    }

    #[test]
    fn rejects_wrong_host_method_and_oversized_headers_then_accepts_a_valid_request() {
        let started = start_callback("state-host").unwrap();
        let port = port_of(&started.redirect_uri);
        let handle = started.handle;
        let client = std::thread::spawn(move || {
            let _ = send(
                port,
                "GET /callback?code=x&state=state-host HTTP/1.1\r\nHost: example.test\r\n\r\n",
            );
            let _ = send(
                port,
                format!(
                    "POST /callback?code=x&state=state-host HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
                ),
            );
            let oversized = format!(
                "GET /callback?state=state-host HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX: {}\r\n\r\n",
                "a".repeat(9000)
            );
            let _ = send(port, oversized);
            send(
                port,
                format!(
                    "GET /callback?code=accepted&state=state-host HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
                ),
            )
        });
        let outcome = wait_callback(handle, 3000).unwrap();
        let _ = client.join().unwrap();
        assert_eq!(outcome.status, "ok");
        assert_eq!(outcome.code.as_deref(), Some("accepted"));
    }

    #[test]
    fn times_out_and_can_be_cancelled() {
        let started = start_callback("state-timeout").unwrap();
        assert_eq!(wait_callback(started.handle, 20).unwrap().status, "timeout");
        let started = start_callback("state-cancel").unwrap();
        pending()
            .lock()
            .unwrap()
            .get(&started.handle)
            .unwrap()
            .cancelled
            .store(true, Ordering::Relaxed);
        assert_eq!(
            wait_callback(started.handle, 3000).unwrap().status,
            "cancelled"
        );
    }
}
