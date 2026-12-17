//! Small, non-pooling HTTP/1 clients for the private compiler and the Unix host socket.
use super::validation::check_wifi;
use crate::{Error, Result};
use axum::{
    body::{Body, Bytes},
    http::{Request, Uri},
    response::{IntoResponse, Response},
};
use futures_util::{StreamExt, stream};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{body::Incoming, client::conn::http1};
use hyper_util::rt::TokioIo;
use serde_json::{Value, json};
use std::{env, io, net::Ipv4Addr, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::{TcpStream, UnixStream},
    time::{Instant, timeout, timeout_at},
};

fn no_builder() -> Error {
    Error::new(
        503,
        "FIRMWARE_BUILDER_UNAVAILABLE",
        "Der Firmware-Builder ist nicht erreichbar oder nicht eingerichtet.",
    )
}
fn no_agent() -> Error {
    Error::new(
        503,
        "HOST_AGENT_UNAVAILABLE",
        "Der Raspberry-Pi-Dienst ist nicht erreichbar oder nicht eingerichtet.",
    )
}
fn no_download() -> Error {
    Error::new(
        503,
        "FIRMWARE_DOWNLOAD_UNAVAILABLE",
        "Das Firmware-Archiv ist nicht verfügbar oder ungültig.",
    )
}

type Upstream = hyper::Response<Incoming>;

async fn http<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
    stream: S,
    host: &str,
    token: &str,
    method: &str,
    path: &str,
    body: Option<&Value>,
) -> Option<Upstream> {
    let bytes = match body {
        Some(value) => Bytes::from(serde_json::to_vec(value).ok()?),
        None => Bytes::new(),
    };
    let request = Request::builder()
        .method(method)
        .uri(path)
        .header("Host", host)
        .header("Authorization", format!("Bearer {token}"))
        .header("Content-Type", "application/json")
        .header("Content-Length", bytes.len())
        .header("Connection", "close")
        .body(Full::new(bytes))
        .ok()?;
    let (mut client, conn) = http1::Builder::new()
        .max_buf_size(16384)
        .handshake(TokioIo::new(stream))
        .await
        .ok()?;
    tokio::spawn(async move {
        let _ = conn.await;
    });
    client.send_request(request).await.ok()
}

async fn json_body(response: Upstream) -> Option<Value> {
    let data = Limited::new(response.into_body(), 8192)
        .collect()
        .await
        .ok()?
        .to_bytes();
    serde_json::from_slice(&data).ok()
}

pub(super) async fn builder(method: &str, path: &str, body: Option<&Value>) -> Result<Upstream> {
    let limit = if path == "/health" {
        3
    } else if method == "POST" {
        10
    } else {
        5
    };
    timeout(Duration::from_secs(limit), async {
        let uri = env::var("FIRMWARE_BUILDER_URL").ok()?.parse::<Uri>().ok()?;
        let token = env::var("FIRMWARE_BUILDER_TOKEN").ok()?;
        let authority = uri.authority()?.as_str();
        if uri.scheme_str() != Some("http") || authority.contains('@') || token.is_empty() {
            return None;
        }
        let host = uri.host()?.trim_matches(['[', ']']);
        let socket = TcpStream::connect((host, uri.port_u16().unwrap_or(80)))
            .await
            .ok()?;
        http(socket, authority, &token, method, path, body).await
    })
    .await
    .ok()
    .flatten()
    .ok_or_else(no_builder)
}

pub(super) async fn available() -> bool {
    builder("GET", "/health", None)
        .await
        .is_ok_and(|r| r.status().is_success())
}

pub(super) async fn build_status(id: &str, body: Option<&Value>) -> Result<&'static str> {
    let res = if body.is_some() {
        builder("POST", "/builds", body).await?
    } else {
        builder("GET", &format!("/builds/{id}"), None).await?
    };
    if res.status() == 404 && body.is_none() {
        return Err(Error::new(
            409,
            "FIRMWARE_BUILD_LOST",
            "Der Builder kennt diesen Auftrag nicht mehr.",
        ));
    }
    if !res.status().is_success() {
        return Err(no_builder());
    }
    let value = timeout(Duration::from_secs(5), json_body(res))
        .await
        .ok()
        .flatten()
        .ok_or_else(no_builder)?;
    if value["id"] != id {
        return Err(no_builder());
    }
    match value["status"].as_str() {
        Some("QUEUED" | "BUILDING") => Ok("BUILDING"),
        Some("READY") => Ok("READY"),
        Some("FAILED") => Ok("FAILED"),
        _ => Err(no_builder()),
    }
}

pub(super) async fn agent(path: &str, body: Option<&Value>) -> Result<Value> {
    timeout(
        Duration::from_secs(if body.is_some() { 40 } else { 10 }),
        async {
            let token_path = env::var_os("HOST_AGENT_TOKEN_FILE")
                .unwrap_or_else(|| "/run/growboss-host/token".into());
            let socket_path = env::var_os("HOST_AGENT_SOCKET")
                .unwrap_or_else(|| "/run/growboss-host/agent.sock".into());
            let token = std::fs::read_to_string(token_path).map_err(|_| no_agent())?;
            let token = token.trim();
            if token.len() != 64
                || !token
                    .bytes()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            {
                return Err(no_agent());
            }
            let socket = UnixStream::connect(socket_path)
                .await
                .map_err(|_| no_agent())?;
            let method = if body.is_some() { "POST" } else { "GET" };
            let res = http(socket, "localhost", token, method, path, body)
                .await
                .ok_or_else(no_agent)?;
            if res.status() != 200 {
                return Err(Error::new(
                    503,
                    "HOTSPOT_UNAVAILABLE",
                    "Der Hotspot ist nicht aktiv oder konnte nicht eingerichtet werden.",
                ));
            }
            json_body(res).await.ok_or_else(no_agent)
        },
    )
    .await
    .map_err(|_| no_agent())?
}

pub(super) async fn hotspot_credentials(input: Option<&Value>) -> Result<Value> {
    let v = agent(
        if input.is_some() {
            "/hotspot"
        } else {
            "/hotspot/credentials"
        },
        input,
    )
    .await?;
    if v.as_object().is_some_and(|obj| obj.len() == 3)
        && let (Some(ssid), Some(password), Some(address)) = (
            v["ssid"].as_str(),
            v["password"].as_str(),
            v["address"].as_str(),
        )
        && check_wifi(ssid, password, false)
        && address.parse::<Ipv4Addr>().is_ok()
    {
        return Ok(v);
    }
    Err(no_agent())
}

pub(super) async fn hotspot() -> Value {
    if let Ok(value) = agent("/status", None).await
        && value.as_object().is_some_and(|obj| {
            obj.len() == 5
                && ["ssid", "address", "message"]
                    .iter()
                    .all(|k| obj.get(*k).is_some_and(|v| v.is_null() || v.is_string()))
        })
        && value["available"].is_boolean()
        && value["active"].is_boolean()
    {
        return value;
    }
    json!({"available":false,"active":false,"ssid":null,"address":null,
        "message":"Der Raspberry-Pi-Dienst ist nicht verbunden. Auf dem Pi einmalig den Host-Dienst installieren."})
}

pub(super) async fn download(id: &str) -> Result<Response> {
    let deadline = Instant::now() + Duration::from_secs(30);
    let response = builder("GET", &format!("/builds/{id}/download"), None).await?;
    stream_archive(id, response, deadline).await
}

async fn stream_archive(id: &str, response: Upstream, deadline: Instant) -> Result<Response> {
    // The local compiler always sends the size. Hyper enforces this length on the wire.
    let len = response
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<usize>().ok())
        .filter(|n| (4..=32 * 1024 * 1024).contains(n))
        .ok_or_else(no_download)?;
    if response.status() != 200 || response.headers().contains_key("transfer-encoding") {
        return Err(no_download());
    }
    let mut body = response.into_body().into_data_stream();
    let mut prefix = Vec::new();
    while prefix.len() < 4 {
        let bytes = timeout_at(deadline, body.next())
            .await
            .ok()
            .flatten()
            .and_then(|r| r.ok())
            .ok_or_else(no_download)?;
        prefix.extend_from_slice(&bytes);
    }
    if !prefix.starts_with(b"PK\x03\x04") {
        return Err(no_download());
    }
    let first = stream::once(async move { Ok::<_, io::Error>(Bytes::from(prefix)) });
    let rest = stream::try_unfold(body, move |mut data| async move {
        let result = timeout_at(deadline, data.next())
            .await
            .map_err(|_| io::ErrorKind::TimedOut)?;
        match result {
            Some(Ok(chunk)) => Ok(Some((chunk, data))),
            Some(Err(_)) => Err(io::Error::from(io::ErrorKind::UnexpectedEof)),
            None => Ok(None),
        }
    });
    let headers = [
        ("content-type", "application/zip".to_string()),
        ("content-length", len.to_string()),
        ("cache-control", "private, no-store".to_string()),
        (
            "content-disposition",
            format!("attachment; filename=\"growboss-firmware-{id}.zip\""),
        ),
    ];
    Ok((headers, Body::from_stream(first.chain(rest))).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt, duplex};

    async fn private_response(size: usize, payload: &'static [u8]) -> Upstream {
        let (client, mut peer) = duplex(128);
        tokio::spawn(async move {
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                request.push(peer.read_u8().await.unwrap());
                assert!(request.len() < 2048);
            }
            let request = String::from_utf8(request).unwrap().to_ascii_lowercase();
            assert!(request.starts_with("get /builds/test/download http/1.1\r\n"));
            assert!(request.contains("\r\nauthorization: bearer test-token\r\n"));
            peer.write_all(
                format!("HTTP/1.1 200 OK\r\nContent-Length: {size}\r\nConnection: close\r\n\r\n")
                    .as_bytes(),
            )
            .await
            .unwrap();
            peer.write_all(payload).await.unwrap();
        });
        http(
            client,
            "localhost",
            "test-token",
            "GET",
            "/builds/test/download",
            None,
        )
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn zip_download_preserves_bytes_and_checks_size_and_signature() {
        let payload = b"PK\x03\x04private firmware";
        let deadline = Instant::now() + Duration::from_secs(2);
        let upstream = private_response(payload.len(), payload).await;
        let response = stream_archive("test", upstream, deadline).await.unwrap();
        assert_eq!(response.headers()["content-type"], "application/zip");
        assert_eq!(response.headers()["cache-control"], "private, no-store");
        let body = response.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(body.as_ref(), payload);

        for (size, content) in [
            (4, b"HTML".as_slice()),
            (33_554_433, b"PK\x03\x04".as_slice()),
            (3, b"PK\x03".as_slice()),
        ] {
            let upstream = private_response(size, content).await;
            let error = stream_archive("test", upstream, deadline)
                .await
                .unwrap_err();
            assert_eq!(error.code, "FIRMWARE_DOWNLOAD_UNAVAILABLE");
        }
    }

    #[tokio::test]
    async fn private_service_json_has_a_hard_size_limit() {
        let json = b"{\"active\":true}";
        let upstream = private_response(json.len(), json).await;
        assert_eq!(json_body(upstream).await.unwrap()["active"], true);
        // Valid JSON even above the threshold, so this checks size and not parsing.
        const LARGE: [u8; 8193] = {
            let mut data = [b' '; 8193];
            data[0] = b'{';
            data[1] = b'}';
            data
        };
        let within = private_response(8192, &LARGE[..8192]).await;
        assert_eq!(json_body(within).await.unwrap(), json!({}));
        let oversized = private_response(8193, &LARGE).await;
        assert!(json_body(oversized).await.is_none());
    }
}
