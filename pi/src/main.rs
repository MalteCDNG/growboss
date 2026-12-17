#![forbid(unsafe_code)]

mod control;
mod core;
mod http;
mod mqtt;
mod profiles;
mod provision;

use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use chrono::{DateTime, SecondsFormat, Utc};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    env,
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, Mutex, MutexGuard, atomic::AtomicU64},
    time::{Duration, Instant},
};
use tokio::sync::broadcast;

type Result<T> = std::result::Result<T, Error>;
#[derive(Debug)]
struct Error {
    status: u16,
    pub code: &'static str,
    message: &'static str,
}

impl Error {
    fn new(status: u16, code: &'static str, message: &'static str) -> Self {
        Self {
            status,
            code,
            message,
        }
    }
    fn bad() -> Self {
        Self::new(400, "VALIDATION_ERROR", "Ungültige Eingabe.")
    }
    fn internal() -> Self {
        Self::new(500, "INTERNAL_ERROR", "Interner Fehler im Controller.")
    }
    fn pending() -> Self {
        Self::new(
            409,
            "COMMAND_PENDING",
            "Ein Befehl wartet noch auf Bestätigung.",
        )
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
impl std::error::Error for Error {}
impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        if e.sqlite_error_code() == Some(rusqlite::ErrorCode::ConstraintViolation) {
            return Self::new(409, "CONFLICT", "Der Eintrag ist bereits vergeben.");
        }
        eprintln!("SQLite: {:?}", e.sqlite_error_code());
        Self::internal()
    }
}
impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::bad()
    }
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (
            StatusCode::from_u16(self.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
            Json(json!({"error":{"code":self.code,"message":self.message}})),
        )
            .into_response()
    }
}

fn now() -> i64 {
    Utc::now().timestamp_millis()
}
fn iso(ms: i64) -> String {
    DateTime::from_timestamp_millis(ms)
        .unwrap_or_default()
        .to_rfc3339_opts(SecondsFormat::Millis, true)
}
fn parse_time(s: &str) -> Result<i64> {
    DateTime::parse_from_rfc3339(s)
        .map(|d| d.timestamp_millis())
        .map_err(|_| Error::bad())
}
fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn valid_key(s: &str) -> bool {
    (1..=64).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}
fn name(s: &str) -> Result<&str> {
    let v = s.trim();
    if (1..=120).contains(&v.chars().count()) {
        Ok(v)
    } else {
        Err(Error::bad())
    }
}

struct Config {
    bind: SocketAddr,
    web: PathBuf,
    offline_secs: i64,
    fresh_secs: i64,
    max_pump_secs: i64,
    timeout_secs: i64,
    tank_min: f64,
    mqtt_host: String,
    mqtt_port: u16,
    username: String,
    password: String,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            bind: SocketAddr::from(([127, 0, 0, 1], 3000)),
            web: PathBuf::from("web/dist"),
            offline_secs: 45,
            fresh_secs: 60,
            max_pump_secs: 45,
            timeout_secs: 60,
            tank_min: 5.,
            mqtt_host: "127.0.0.1".into(),
            mqtt_port: 1883,
            username: "growboss".into(),
            password: String::new(),
        }
    }
}

impl Config {
    fn load() -> std::result::Result<Self, String> {
        fn setting<T: std::str::FromStr + PartialOrd>(
            key: &str,
            default: T,
            min: T,
            max: T,
        ) -> std::result::Result<T, String> {
            let Ok(s) = env::var(key) else {
                return Ok(default);
            };
            s.parse()
                .ok()
                .filter(|v| *v >= min && *v <= max)
                .ok_or_else(|| format!("{key} ungültig"))
        }
        let mut c = Self::default();
        c.offline_secs = setting("NODE_OFFLINE_SECONDS", c.offline_secs, 10, 3600)?;
        c.fresh_secs = setting("SENSOR_FRESHNESS_SECONDS", c.fresh_secs, 10, 3600)?;
        c.max_pump_secs = setting("MAX_PUMP_DURATION_SECONDS", c.max_pump_secs, 1, 120)?;
        c.timeout_secs = setting("COMMAND_TIMEOUT_SECONDS", c.timeout_secs, 5, 300)?;
        c.tank_min = setting("TANK_EMPTY_THRESHOLD_PERCENT", c.tank_min, 0., 100.)?;
        if c.timeout_secs <= c.max_pump_secs {
            return Err(
                "COMMAND_TIMEOUT_SECONDS muss größer als MAX_PUMP_DURATION_SECONDS sein".into(),
            );
        }
        if let Ok(v) = env::var("GROWBOSS_BIND") {
            c.bind = v.parse().map_err(|_| "GROWBOSS_BIND erwartet IP:Port")?;
        }
        if let Some(v) = env::var_os("GROWBOSS_WEB") {
            c.web = v.into();
        }
        if let Ok(v) = env::var("MQTT_URL") {
            let authority = v
                .strip_prefix("mqtt://")
                .and_then(|s| {
                    s.trim_end_matches('/')
                        .parse::<axum::http::uri::Authority>()
                        .ok()
                })
                .filter(|s| !s.as_str().contains('@') && !s.host().is_empty())
                .ok_or("MQTT_URL erwartet mqtt://Host:Port (lokaler Broker)")?;
            c.mqtt_host = authority.host().trim_matches(['[', ']']).into();
            c.mqtt_port = authority.port_u16().unwrap_or(1883);
            if c.mqtt_port == 0
                || authority.as_str() != authority.host() && authority.port_u16().is_none()
            {
                return Err("MQTT-Port ungültig".into());
            }
        }
        if let Ok(v) = env::var("MQTT_USERNAME") {
            c.username = v;
        }
        if let Ok(v) = env::var("MQTT_PASSWORD") {
            c.password = v;
        }
        if !valid_key(&c.username) || c.password.len() > 1024 || c.password.starts_with("CHANGE_ME")
        {
            return Err("MQTT-Zugangsdaten ungültig".into());
        }
        Ok(c)
    }
}

#[derive(Default)]
struct Metrics {
    requests: AtomicU64,
    received: AtomicU64,
    rejected: AtomicU64,
    sent: AtomicU64,
    readings: AtomicU64,
}

#[derive(Clone)]
struct App {
    config: Arc<Config>,
    database: Arc<Mutex<Connection>>,
    events: broadcast::Sender<Arc<str>>,
    broker: Arc<mqtt::Broker>,
    metrics: Arc<Metrics>,
    started: Instant,
    rate: Arc<Mutex<http::RateLimit>>,
}

impl App {
    fn new(mut db: Connection, config: Config) -> Result<Self> {
        // One writer, 512 KiB page-cache target, no mmap and frequent WAL checkpoints.
        db.execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;
            PRAGMA synchronous=FULL; PRAGMA cache_size=-512; PRAGMA mmap_size=0;
            PRAGMA wal_autocheckpoint=256; PRAGMA journal_size_limit=2097152;
            PRAGMA temp_store=FILE;",
        )?;
        db.busy_timeout(Duration::from_millis(500))?;
        let tx = db.transaction()?;
        tx.execute_batch(include_str!("schema.sql"))?;
        tx.execute_batch(include_str!("control.sql"))?;
        tx.execute_batch(include_str!("provision.sql"))?;
        profiles::seed(&tx)?;
        // Do not trust an ONLINE state persisted by the previous process.
        tx.execute(
            "UPDATE nodes SET status='OFFLINE' WHERE status IN ('ONLINE','DEGRADED')",
            [],
        )?;
        tx.commit()?;
        Ok(Self {
            config: Arc::new(config),
            database: Arc::new(Mutex::new(db)),
            events: broadcast::channel(32).0,
            broker: Arc::default(),
            metrics: Arc::default(),
            started: Instant::now(),
            rate: Arc::default(),
        })
    }
    fn db(&self) -> Result<MutexGuard<'_, Connection>> {
        self.database.lock().map_err(|_| Error::internal())
    }
    fn emit(&self, kind: &str) {
        if self.events.receiver_count() != 0 {
            let _ = self.events.send(
                json!({"type":kind,"timestamp":iso(now())})
                    .to_string()
                    .into(),
            );
        }
    }
    fn connected(&self) -> bool {
        self.broker.connected()
    }
    fn publish(&self, key: &str, command: &Value) -> Result<()> {
        self.broker.send(key, "commands", command)
    }
}

#[cfg(test)]
fn test_app() -> App {
    App::new(Connection::open_in_memory().unwrap(), Config::default()).unwrap()
}

fn main() -> std::result::Result<(), Box<dyn std::error::Error>> {
    if let Some(flag) = env::args_os().nth(1) {
        if flag != "--healthcheck" {
            return Err("Usage: growboss-pi [--healthcheck]".into());
        }
        return http::probe();
    }
    // Serve HTTP and MQTT on one event loop. Only blocking file reads and
    // hostname resolution need auxiliary threads.
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .max_blocking_threads(2)
        .build()?
        .block_on(run())
}

async fn run() -> std::result::Result<(), Box<dyn std::error::Error>> {
    // As PID 1 in a scratch container the default SIGTERM action is ignored.
    // Return through the runtime so remaining tasks and SQLite are dropped.
    use tokio::signal::unix::{SignalKind, signal};
    let mut terminate = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let config = Config::load()?;
    let listener = tokio::net::TcpListener::bind(config.bind).await?;
    let file = env::var_os("GROWBOSS_DB").unwrap_or_else(|| "growboss.sqlite".into());
    let app = App::new(Connection::open(file)?, config)?;
    provision::start(&app)?;
    if !app.config.password.is_empty() {
        tokio::spawn(mqtt::run(app.clone()));
    } else {
        eprintln!("MQTT_PASSWORD fehlt – MQTT und Aktoren bleiben aus.");
    }
    let timer = app.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(5));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            if let Err(e) = mqtt::expire_presence(&timer) {
                eprintln!("Presence: {e}");
            }
            if let Err(e) = control::tick(&timer) {
                eprintln!("Steuerung: {e}");
            }
        }
    });
    eprintln!("Growboss Pi http://{}", listener.local_addr()?);
    tokio::select! {
        result = http::serve(listener, app) => result?,
        _ = terminate.recv() => {},
        _ = interrupt.recv() => {},
    }
    Ok(())
}

#[cfg(test)]
mod tests;
