use crate::{App, Error, Result, control, core, iso, now, profiles, provision};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Request, State},
    http::{HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response, Sse, sse::Event},
    routing::get,
};
use futures_util::stream;
use hyper_util::rt::{TokioIo, TokioTimer};
use serde_json::{Value, json};
use std::{
    convert::Infallible,
    sync::{Arc, atomic::Ordering},
    time::Duration,
};
use tokio::{
    sync::{Semaphore, broadcast},
    time::timeout,
};
use tower::Service;
use tower_http::services::{ServeDir, ServeFile};

// A scratch image has no shell or curl. Use the same binary without starting a
// second runtime or opening the database. The broker has its own health check.
pub fn probe() -> std::result::Result<(), Box<dyn std::error::Error>> {
    use std::{
        io::{Read, Write},
        net::{SocketAddr, TcpStream},
    };
    let mut address: SocketAddr = std::env::var("GROWBOSS_BIND")
        .unwrap_or_else(|_| "127.0.0.1:3000".into())
        .parse()?;
    if address.ip().is_unspecified() {
        address.set_ip(if address.is_ipv4() {
            std::net::Ipv4Addr::LOCALHOST.into()
        } else {
            std::net::Ipv6Addr::LOCALHOST.into()
        });
    }
    let limit = Duration::from_secs(2);
    let mut stream = TcpStream::connect_timeout(&address, limit)?;
    stream.set_read_timeout(Some(limit))?;
    stream.set_write_timeout(Some(limit))?;
    stream
        .write_all(b"GET /api/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")?;
    let mut status = [0; 13];
    stream.read_exact(&mut status)?;
    if &status != b"HTTP/1.1 200 " {
        return Err("Controller unavailable".into());
    }
    Ok(())
}

fn rss() -> Option<u64> {
    let stats = std::fs::read_to_string("/proc/self/status").ok()?;
    let kib = stats
        .lines()
        .find_map(|s| s.strip_prefix("VmRSS:"))?
        .split_whitespace()
        .next()?
        .parse::<u64>()
        .ok()?;
    Some(kib * 1024)
}

async fn health(State(app): State<App>) -> Result<Response> {
    let up = app
        .db()?
        .query_row("SELECT count(*) FROM setup", [], |_| Ok(()))
        .is_ok();
    let connected = app.connected();
    let code = if up {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    Ok((
        code,
        Json(json!({
            "database":if up{"up"}else{"down"}, "status":if up&&connected{"ok"}else{"degraded"},
            "mqtt":if connected{"connected"}else{"disconnected"}, "timestamp":iso(now()),
            "uptimeSeconds":app.started.elapsed().as_secs(), "rssBytes":rss()
        })),
    )
        .into_response())
}

async fn containers() -> Json<Value> {
    Json(
        json!({"available":false,"reason":"not_configured","checkedAt":iso(now()),"containers":[]}),
    )
}

async fn metrics(State(app): State<App>) -> Result<String> {
    let m = &app.metrics;
    let online: i64 = app.db()?.query_row(
        "SELECT count(*) FROM nodes WHERE archived_at IS NULL AND status='ONLINE'",
        [],
        |r| r.get(0),
    )?;
    Ok(format!(
        "growboss_nodes_online {online}\ngrowboss_api_requests_total {}\ngrowboss_mqtt_messages_received_total {}\ngrowboss_mqtt_messages_rejected_total {}\ngrowboss_mqtt_messages_sent_total {}\ngrowboss_sensor_readings_total {}\ngrowboss_process_resident_memory_bytes {}\n",
        m.requests.load(Ordering::Relaxed),
        m.received.load(Ordering::Relaxed),
        m.rejected.load(Ordering::Relaxed),
        m.sent.load(Ordering::Relaxed),
        m.readings.load(Ordering::Relaxed),
        rss().unwrap_or_default()
    ))
}

async fn events(State(app): State<App>) -> Response {
    if app.events.receiver_count() >= 12 {
        return busy();
    }
    let changes = stream::unfold(app.events.subscribe(), |mut rx| async move {
        let event = match timeout(Duration::from_secs(15), rx.recv()).await {
            Ok(Ok(s)) => Event::default().data(s.as_ref()),
            Ok(Err(broadcast::error::RecvError::Lagged(_))) => {
                Event::default().data(r#"{"type":"telemetry"}"#)
            }
            Ok(Err(broadcast::error::RecvError::Closed)) => return None,
            Err(_) => Event::default()
                .data(json!({"type":"heartbeat","timestamp":iso(now())}).to_string()),
        };
        Some((Ok::<_, Infallible>(event), rx))
    });
    Sse::new(changes).into_response()
}

fn busy() -> Response {
    Error::new(429, "HTTP_429", "Zu viele Anfragen.").into_response()
}

fn valid_path(path: &str) -> bool {
    let mut parts = path.trim_start_matches('/').split('/');
    match (parts.next(), parts.next()) {
        (Some("nodes"), Some("provision")) => true,
        (
            Some("nodes" | "plants" | "automation-rules" | "firmware-builds" | "devices"),
            Some(key),
        ) => key.len() == 36 && uuid::Uuid::try_parse(key).is_ok(),
        _ => true,
    }
}

// The Pi socket proxy has one local address. Keep two fixed-size counters
// for the installation instead of an unbounded table of client identities.
#[derive(Default)]
pub struct RateLimit {
    minute: u64,
    reads: u16,
    writes: u16,
}
impl RateLimit {
    fn allow(&mut self, seconds: u64, read: bool) -> bool {
        let minute = seconds / 60;
        if minute != self.minute {
            *self = Self {
                minute,
                ..Self::default()
            };
        }
        let (count, limit) = if read {
            (&mut self.reads, 600)
        } else {
            (&mut self.writes, 60)
        };
        if *count >= limit {
            return false;
        }
        *count += 1;
        true
    }
}

async fn guard(State(app): State<App>, req: Request, next: Next) -> Response {
    app.metrics.requests.fetch_add(1, Ordering::Relaxed);
    let read = matches!(*req.method(), Method::GET | Method::HEAD);
    let elapsed = app.started.elapsed().as_secs();
    if !matches!(req.uri().path(), "/health" | "/metrics")
        && !app.rate.lock().is_ok_and(|mut r| r.allow(elapsed, read))
    {
        let mut response = busy();
        response
            .headers_mut()
            .insert(header::RETRY_AFTER, HeaderValue::from(60 - elapsed % 60));
        return response;
    }
    if !valid_path(req.uri().path()) {
        return Error::bad().into_response();
    }
    if !read {
        let headers = req.headers();
        let same_origin = headers.get(header::ORIGIN).is_none_or(|origin| {
            let host = headers.get(header::HOST).and_then(|h| h.to_str().ok());
            let Some(o) = origin.to_str().ok() else {
                return false;
            };
            host.is_some()
                && o.strip_prefix("http://")
                    .or_else(|| o.strip_prefix("https://"))
                    == host
        });
        if !same_origin
            || headers
                .get("sec-fetch-site")
                .is_some_and(|s| s == "cross-site")
        {
            return Error::new(403, "ORIGIN_DENIED", "Fremder Ursprung.").into_response();
        }
    }
    let deadline = if req.uri().path() == "/hotspot" {
        55
    } else {
        30
    };
    let response = match timeout(Duration::from_secs(deadline), next.run(req)).await {
        Err(_) => return Error::new(408, "REQUEST_TIMEOUT", "Zeitüberschreitung.").into_response(),
        Ok(r) => r,
    };
    // Axum extraction failures should not leak submitted network credentials.
    if matches!(response.status().as_u16(), 400 | 415 | 422)
        && !response
            .headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|h| h == "application/json")
    {
        return Error::bad().into_response();
    }
    response
}

async fn headers(req: Request, next: Next) -> Response {
    let mut r = next.run(req).await;
    let h = r.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    h.insert(header::CONTENT_SECURITY_POLICY,HeaderValue::from_static("default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'"));
    r
}

pub fn router(app: App) -> Router {
    let api = Router::new()
        .route("/health", get(health))
        .route("/metrics", get(metrics))
        .route("/events", get(events))
        .route("/container-status", get(containers))
        .merge(core::routes())
        .merge(profiles::routes())
        .merge(control::routes())
        .merge(provision::routes())
        .fallback(|| async { Error::new(404, "NOT_FOUND", "Pfad nicht gefunden.") })
        .layer(DefaultBodyLimit::max(32768))
        .layer(middleware::from_fn_with_state(app.clone(), guard));
    let web = &app.config.web;
    let files = ServeDir::new(web)
        .with_buf_chunk_size(16 * 1024)
        .precompressed_gzip()
        .fallback(ServeFile::new(web.join("index.html")));
    Router::new()
        .nest("/api", api)
        .fallback_service(files)
        .layer(middleware::from_fn(headers))
        .with_state(app)
}

// A bounded number of HTTP/1 connections and small per-socket buffers also
// bound the memory consumed by slow readers, downloads and SSE clients.
pub async fn serve(listener: tokio::net::TcpListener, app: App) -> std::io::Result<()> {
    let router = router(app);
    let pool = Arc::new(Semaphore::new(32));
    loop {
        let permit = pool
            .clone()
            .acquire_owned()
            .await
            .expect("semaphore stays open");
        let (socket, _) = listener.accept().await?;
        let router = router.clone();
        tokio::spawn(async move {
            let _permit = permit;
            let svc = hyper::service::service_fn(move |request| router.clone().call(request));
            let _ = hyper::server::conn::http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(10))
                .max_buf_size(16384)
                .max_headers(64)
                .serve_connection(TokioIo::new(socket), svc)
                .await;
        });
    }
}
