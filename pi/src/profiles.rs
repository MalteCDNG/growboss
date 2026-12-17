use crate::{App, Error, Result, name, now, valid_key};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post, put},
};
use rusqlite::{Connection, params};
use serde_json::{Value, json};

pub fn routes() -> Router<App> {
    Router::new()
        .route("/settings", get(settings))
        .route("/profiles", post(create))
        .route("/profiles/{key}", put(update).delete(remove))
}

pub fn seed(db: &Connection) -> Result<()> {
    let tomato = include_str!("tomato.json");
    db.execute(
        "INSERT OR IGNORE INTO profiles(key,definition) VALUES ('tomato',?)",
        [tomato],
    )?;
    Ok(())
}

pub fn fields(value: &Value, allowed: &[&str]) -> Result<()> {
    if value
        .as_object()
        .is_some_and(|o| o.keys().all(|k| allowed.contains(&k.as_str())))
    {
        Ok(())
    } else {
        Err(Error::bad())
    }
}

fn range(v: &Value, a: &str, b: &str, min: f64, max: f64) -> Result<()> {
    fields(v, &[a, b])?;
    let lo = v[a].as_f64().ok_or_else(Error::bad)?;
    let hi = v[b].as_f64().ok_or_else(Error::bad)?;
    if min <= lo && lo <= hi && hi <= max {
        Ok(())
    } else {
        Err(Error::bad())
    }
}

fn clock(v: &Value) -> Result<&str> {
    let s = v.as_str().ok_or_else(Error::bad)?;
    if s.len() == 5 && chrono::NaiveTime::parse_from_str(s, "%H:%M").is_ok() {
        Ok(s)
    } else {
        Err(Error::bad())
    }
}

fn validate(v: &mut Value) -> Result<()> {
    fields(v, &["key", "name", "irrigation", "lighting", "climate"])?;
    if !v["key"].as_str().is_some_and(valid_key) {
        return Err(Error::bad());
    }
    v["name"] = json!(name(v["name"].as_str().ok_or_else(Error::bad)?)?);
    let irrigation = &v["irrigation"];
    fields(irrigation, &["moisture", "limits"])?;
    range(&irrigation["moisture"], "targetMin", "targetMax", 0., 100.)?;
    let l = &irrigation["limits"];
    fields(
        l,
        &["maxPerCycleMl", "minimumIntervalMinutes", "maxPerDayMl"],
    )?;
    let cycle = l["maxPerCycleMl"].as_u64().ok_or_else(Error::bad)?;
    let minutes = l["minimumIntervalMinutes"]
        .as_u64()
        .ok_or_else(Error::bad)?;
    let day = l["maxPerDayMl"].as_u64().ok_or_else(Error::bad)?;
    if !(1..=1000).contains(&cycle)
        || !(1..=u32::MAX as u64).contains(&minutes)
        || !(cycle..=u32::MAX as u64).contains(&day)
    {
        return Err(Error::bad());
    }
    if let Some(light) = v.get("lighting") {
        fields(light, &["photoperiod", "brightnessPercent"])?;
        let p = &light["photoperiod"];
        fields(p, &["start", "end"])?;
        if clock(&p["start"])? == clock(&p["end"])?
            || light["brightnessPercent"].as_u64().is_none_or(|v| v > 100)
        {
            return Err(Error::bad());
        }
    }
    if let Some(c) = v.get("climate") {
        fields(c, &["temperature"])?;
        range(&c["temperature"], "min", "max", -80., 120.)?;
    }
    Ok(())
}

pub fn missing() -> Error {
    Error::new(404, "PROFILE_NOT_FOUND", "Profil nicht gefunden.")
}

async fn settings(State(app): State<App>) -> Result<Json<Value>> {
    let db = app.db()?;
    let mut q =
        db.prepare("SELECT definition,key FROM profiles WHERE archived_at IS NULL ORDER BY rowid")?;
    let mut rows = q.query([])?;
    let mut profiles = Vec::new();
    while let Some(row) = rows.next()? {
        let mut v: Value = row.get(0)?;
        v["canDelete"] = json!(row.get::<_, String>(1)? != "tomato");
        profiles.push(v);
    }
    let c = &app.config;
    Ok(Json(json!({"profiles":profiles,
        "system":{"version":env!("CARGO_PKG_VERSION"),"environment":"production","apiPort":c.bind.port(),
           "mqttConfigured":!c.password.is_empty(),"mqttHost":c.mqtt_host,"timezone":"Europe/Berlin","authentication":"local-network-only"},
        "safety":{"nodeOfflineSeconds":c.offline_secs,"sensorFreshnessSeconds":c.fresh_secs,
           "maxPumpDurationSeconds":c.max_pump_secs,"commandTimeoutSeconds":c.timeout_secs,"tankEmptyThresholdPercent":c.tank_min}
    })))
}

async fn create(
    State(app): State<App>,
    Json(mut body): Json<Value>,
) -> Result<(StatusCode, Json<Value>)> {
    validate(&mut body)?;
    if app.db()?.execute(
        "INSERT OR IGNORE INTO profiles(key,definition) VALUES (?,?)",
        params![body["key"].as_str(), body.to_string()],
    )? == 0
    {
        return Err(Error::new(
            409,
            "PROFILE_EXISTS",
            "Profilschlüssel bereits vergeben.",
        ));
    }
    app.emit("profile.created");
    Ok((StatusCode::CREATED, Json(body)))
}

async fn update(
    State(app): State<App>,
    Path(key): Path<String>,
    Json(mut body): Json<Value>,
) -> Result<Json<Value>> {
    if !body.is_object() || body.get("key").is_some() {
        return Err(Error::bad());
    }
    body["key"] = json!(key);
    validate(&mut body)?;
    if app.db()?.execute(
        "UPDATE profiles SET definition=? WHERE key=? AND archived_at IS NULL",
        params![body.to_string(), key],
    )? == 0
    {
        return Err(missing());
    }
    app.emit("profile.updated");
    Ok(Json(body))
}

async fn remove(State(app): State<App>, Path(key): Path<String>) -> Result<StatusCode> {
    if !valid_key(&key) {
        return Err(Error::bad());
    }
    if key == "tomato" {
        return Err(Error::new(
            409,
            "PROFILE_PROTECTED",
            "Standardprofil ist geschützt.",
        ));
    }
    let mut db = app.db()?;
    let tx = db.transaction()?;
    if tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM plants WHERE profile_key=? AND archived_at IS NULL)",
        [&key],
        |r| r.get(0),
    )? {
        return Err(Error::new(
            409,
            "PROFILE_IN_USE",
            "Profil wird noch verwendet.",
        ));
    }
    if tx.execute(
        "UPDATE profiles SET archived_at=coalesce(archived_at,?) WHERE key=?",
        params![now(), key],
    )? == 0
    {
        return Err(missing());
    }
    tx.commit()?;
    app.emit("profile.deleted");
    Ok(StatusCode::NO_CONTENT)
}
