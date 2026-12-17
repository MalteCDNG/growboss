use crate::{App, Error, Result, control, id, iso, now, parse_time, profiles::fields, valid_key};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::atomic::Ordering;

pub(super) fn handle(app: &App, topic: &[u8], bytes: &[u8], retained: bool) -> Result<()> {
    let (key, kind) = std::str::from_utf8(topic)
        .ok()
        .and_then(|s| s.strip_prefix("growboss/nodes/"))
        .and_then(|s| s.split_once('/'))
        .ok_or_else(Error::bad)?;
    if !valid_key(key) || bytes.len() > 65536 {
        return Err(Error::bad());
    }
    if retained && kind != "status" {
        return Ok(());
    }
    match kind {
        "status" => status(app, key, serde_json::from_slice(bytes)?, retained),
        "telemetry" => telemetry(app, key, serde_json::from_slice(bytes)?),
        "events" => result(app, key, serde_json::from_slice(bytes)?),
        _ => Err(Error::bad()),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Status {
    node_id: String,
    firmware_version: String,
    uptime_seconds: i64,
    capabilities: Vec<String>,
    #[serde(default = "online")]
    status: String,
}
fn online() -> String {
    "ONLINE".into()
}

fn status(app: &App, key: &str, s: Status, retained: bool) -> Result<()> {
    if key != s.node_id
        || !(1..=64).contains(&s.firmware_version.chars().count())
        || s.uptime_seconds < 0
        || !matches!(s.status.as_str(), "ONLINE" | "OFFLINE" | "DEGRADED")
        || s.capabilities.len() > 64
        || s.capabilities.iter().any(|c| {
            !(1..=64).contains(&c.len())
                || !c.as_bytes()[0].is_ascii_lowercase()
                || !c.bytes().all(|v| {
                    v.is_ascii_lowercase() || v.is_ascii_digit() || matches!(v, b'.' | b'-' | b'_')
                })
        })
    {
        return Err(Error::bad());
    }
    let offline = s.status == "OFFLINE";
    if retained && !offline {
        return Ok(());
    }
    let mut db = app.db()?;
    let tx = db.transaction()?;
    let prev=tx.query_row("SELECT id,archived_at IS NOT NULL,status,firmware_version,uptime,hardware FROM nodes WHERE node_key=?",
        [key],|r|Ok((r.get::<_,String>(0)?,r.get::<_,bool>(1)?,r.get::<_,String>(2)?,r.get::<_,Option<String>>(3)?,
                      r.get::<_,Option<i64>>(4)?,r.get::<_,Option<Value>>(5)?))).optional()?;
    let node_id = prev.as_ref().map(|p| p.0.clone()).unwrap_or_else(id);
    if let Some((_, archived, previous, version, uptime, _)) = &prev {
        if *archived {
            return Ok(());
        }
        if offline
            || previous == "OFFLINE"
            || previous == "UNKNOWN"
            || version.as_deref() != Some(&s.firmware_version)
            || uptime.is_none_or(|u| s.uptime_seconds < u)
        {
            control::invalidate_light(&tx, &node_id)?
        }
    }
    tx.execute("INSERT INTO nodes(id,node_key,display_name,firmware_version,last_seen_at,status,capabilities,uptime)
         VALUES(?1,?2,?2,?3,?4,?5,?6,?7)
         ON CONFLICT(node_key) DO UPDATE SET firmware_version=excluded.firmware_version,
         last_seen_at=coalesce(excluded.last_seen_at,nodes.last_seen_at),status=excluded.status,
         capabilities=excluded.capabilities,uptime=excluded.uptime",
         params![node_id,key,s.firmware_version,(!offline).then(now),s.status,serde_json::to_string(&s.capabilities)?,s.uptime_seconds])?;
    for cap in &s.capabilities {
        let device = match cap.as_str() {
            "irrigation.pump" => "pump-01",
            "lighting.light" => "light-01",
            _ => continue,
        };
        let mut metadata = json!({});
        if device == "pump-01"
            && let Some(hw) = prev.as_ref().and_then(|p| p.5.as_ref())
            && hw["pump"]["enabled"] == true
            && let Some(rate) = hw["pump"]["flowMlPerSecond"].as_f64()
            && rate > 0.
        {
            metadata = json!({"calibrationMlPerSecond":rate});
        }
        tx.execute("INSERT OR IGNORE INTO devices(id,node_id,device_key,type,category,name,enabled,metadata)
            VALUES(?1,?2,?3,?4,'ACTUATOR',?4,0,?5)",params![id(),node_id,device,cap,metadata.to_string()])?;
    }
    tx.commit()?;
    if !offline {
        let _ = app
            .broker
            .send(key, "config", &json!({"timestamp":iso(now())}));
    }
    app.emit("node.status");
    Ok(())
}

pub fn expire_presence(app: &App) -> Result<()> {
    let mut db = app.db()?;
    let tx = db.transaction()?;
    let changed = {
        let mut q = tx.prepare(
            "UPDATE nodes SET status='OFFLINE' WHERE status IN ('ONLINE','DEGRADED')
            AND (last_seen_at<? OR last_seen_at>?) RETURNING id",
        )?;
        let time = now();
        let mut rows = q.query(params![time - app.config.offline_secs * 1000, time])?;
        let mut changed = false;
        while let Some(row) = rows.next()? {
            control::invalidate_light(&tx, &row.get::<_, String>(0)?)?;
            changed = true;
        }
        changed
    };
    tx.commit()?;
    if changed {
        app.emit("node.status")
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Telemetry {
    node_id: String,
    timestamp: String,
    readings: Vec<Reading>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Reading {
    device_id: String,
    measurement: String,
    value: f64,
    unit: String,
}
impl Reading {
    fn sensor(&self) -> Result<&'static str> {
        let (kind, unit, min, max) = match self.measurement.as_str() {
            "soil_moisture" => ("irrigation.moisture", "percent", 0., 100.),
            "water_level" => ("irrigation.water_level", "percent", 0., 100.),
            "temperature" => ("climate.temperature", "celsius", -80., 120.),
            "humidity" => ("climate.humidity", "percent", 0., 100.),
            "ec" => ("nutrients.ec", "mS/cm", 0., f64::MAX),
            "ph" => ("nutrients.ph", "pH", 0., 14.),
            _ => return Err(Error::bad()),
        };
        if !valid_key(&self.device_id) || self.unit != unit || !(min..=max).contains(&self.value) {
            return Err(Error::bad());
        }
        Ok(kind)
    }
}

fn telemetry(app: &App, key: &str, t: Telemetry) -> Result<()> {
    let stamp = parse_time(&t.timestamp)?;
    let time = now();
    if t.node_id != key
        || !(1..=64).contains(&t.readings.len())
        || !(time - 7 * 86_400_000..=time + 5000).contains(&stamp)
    {
        return Err(Error::bad());
    }
    let mut db = app.db()?;
    let tx = db.transaction()?;
    let Some((node, status)) = tx
        .query_row(
            "SELECT id,status FROM nodes WHERE node_key=? AND archived_at IS NULL",
            [key],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?
    else {
        return Err(Error::bad());
    };
    let mut inserted = 0;
    let mut soil = None;
    for (index, r) in t.readings.iter().enumerate() {
        let kind = r.sensor()?;
        if t.readings[..index]
            .iter()
            .any(|p| p.device_id == r.device_id && p.measurement == r.measurement)
        {
            return Err(Error::bad());
        }
        let existing = tx
            .query_row(
                "SELECT id,category,type,enabled FROM devices WHERE node_id=? AND device_key=?",
                params![node, r.device_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, bool>(3)?,
                    ))
                },
            )
            .optional()?;
        let sensor_id = if let Some((device, category, registered, enabled)) = existing {
            if category != "SENSOR" || registered != kind {
                return Err(Error::bad());
            }
            if !enabled {
                continue;
            }
            device
        } else {
            let d = id();
            tx.execute("INSERT INTO devices(id,node_id,device_key,type,category,name) VALUES(?1,?2,?3,?4,'SENSOR',?3)",params![d,node,r.device_id,kind])?;
            d
        };
        let count = tx.execute(
            "INSERT OR IGNORE INTO readings(id,timestamp,node_id,device_id,measurement,value,unit)
            VALUES(?,?,?,?,?,?,?)",
            params![id(), stamp, node, sensor_id, r.measurement, r.value, r.unit],
        )?;
        inserted += count;
        if count > 0 && r.measurement == "soil_moisture" && soil.is_none() {
            soil = Some(r.value)
        }
    }
    // Only a new, fresh measurement may renew presence. Never turn a replay
    // or an out-of-order moisture sample into a second watering trigger.
    if inserted > 0 && stamp >= time - app.config.fresh_secs * 1000 {
        if matches!(status.as_str(), "UNKNOWN" | "OFFLINE") {
            control::invalidate_light(&tx, &node)?;
        }
        tx.execute("UPDATE nodes SET last_seen_at=?, status=CASE WHEN status='DEGRADED' THEN status ELSE 'ONLINE' END WHERE id=?",params![time,node])?;
    }
    if soil.is_some() && tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM readings WHERE node_id=? AND measurement='soil_moisture' AND timestamp>?)",
        params![node,stamp],|r|r.get::<_,bool>(0)
    )? {
        soil=None;
    }
    tx.commit()?;
    drop(db);
    if inserted > 0 {
        app.metrics
            .readings
            .fetch_add(inserted as u64, Ordering::Relaxed);
        app.emit("telemetry");
        if let Some(value) = soil {
            control::evaluate(app, &node, stamp, value)?
        }
    }
    Ok(())
}

fn result(app: &App, key: &str, event: Value) -> Result<()> {
    fields(&event, &["commandId", "type", "success", "payload"])?;
    if !event["commandId"]
        .as_str()
        .is_some_and(|s| s.len() == 36 && uuid::Uuid::try_parse(s).is_ok())
    {
        return Err(Error::bad());
    }
    let ok = event["success"].as_bool().ok_or_else(Error::bad)?;
    let payload = &event["payload"];
    fields(
        payload,
        &[
            "requestedMl",
            "actualMl",
            "on",
            "brightnessPercent",
            "errorMessage",
        ],
    )?;
    for (k, max) in [
        ("requestedMl", 1000.),
        ("actualMl", 1000.),
        ("brightnessPercent", 100.),
    ] {
        if let Some(v) = payload.get(k)
            && v.as_f64().is_none_or(|n| !(0.0..=max).contains(&n))
        {
            return Err(Error::bad());
        }
    }
    if payload.get("on").is_some_and(|v| !v.is_boolean())
        || payload
            .get("errorMessage")
            .is_some_and(|v| v.as_str().is_none_or(|s| s.chars().count() > 500))
    {
        return Err(Error::bad());
    }
    let kind = match event["type"].as_str() {
        Some("irrigation.dispense.completed")
            if !ok || (payload["actualMl"].is_number() && payload["requestedMl"].is_number()) =>
        {
            "irrigation.updated"
        }
        Some("lighting.set.completed")
            if !ok || (payload["on"].is_boolean() && payload["brightnessPercent"].is_number()) =>
        {
            "light.updated"
        }
        _ => return Err(Error::bad()),
    };
    let mut db = app.db()?;
    let tx = db.transaction()?;
    control::result(&tx, key, &event)?;
    tx.commit()?;
    app.emit(kind);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_app;
    fn send(app: &App, kind: &str, body: &Value, retain: bool) -> Result<()> {
        handle(
            app,
            format!("growboss/nodes/GB-01/{kind}").as_bytes(),
            &serde_json::to_vec(body)?,
            retain,
        )
    }
    fn hello() -> Value {
        json!({"nodeId":"GB-01","capabilities":["irrigation.pump","lighting.light"],"firmwareVersion":"v1","uptimeSeconds":10})
    }
    fn sample() -> Value {
        json!({"nodeId":"GB-01","timestamp":iso(now()),"readings":[{"deviceId":"tank","unit":"percent","value":70,"measurement":"water_level"}]})
    }

    #[test]
    fn retained_packets_and_archived_keys_do_not_restore_presence() {
        let app = test_app();
        send(&app, "status", &hello(), true).unwrap();
        assert_eq!(
            app.db()
                .unwrap()
                .query_row("SELECT count(*) FROM nodes", [], |r| r.get::<_, usize>(0))
                .unwrap(),
            0
        );
        send(&app, "status", &hello(), false).unwrap();
        let db = app.db().unwrap();
        assert_eq!(
            db.query_row("SELECT sum(enabled) FROM devices", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        db.execute("UPDATE nodes SET last_seen_at=1", []).unwrap();
        drop(db);
        expire_presence(&app).unwrap();
        app.db()
            .unwrap()
            .execute("UPDATE nodes SET archived_at=1", [])
            .unwrap();
        send(&app, "status", &hello(), false).unwrap();
        assert_eq!(
            app.db()
                .unwrap()
                .query_row("SELECT status FROM nodes", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "OFFLINE"
        );
        assert!(send(&app, "telemetry", &sample(), false).is_err());
    }

    #[test]
    fn invalid_samples_rollback_the_whole_batch() {
        let app = test_app();
        send(&app, "status", &hello(), false).unwrap();
        for change in [
            json!({"unit":"pH"}),
            json!({"value":-1}),
            json!({"value":101}),
            json!({"deviceId":"pump-01"}),
            json!({"deviceId":"tank"}),
            json!({"arbitrary":1}),
        ] {
            let mut s = sample();
            let mut other = s["readings"][0].clone();
            other["deviceId"] = json!("second");
            other
                .as_object_mut()
                .unwrap()
                .extend(change.as_object().unwrap().clone());
            s["readings"].as_array_mut().unwrap().push(other);
            assert!(send(&app, "telemetry", &s, false).is_err());
        }
        let mut timed = sample();
        for timestamp in [now() - 8 * 86_400_000, now() + 120_000] {
            timed["timestamp"] = json!(iso(timestamp));
            assert!(send(&app, "telemetry", &timed, false).is_err())
        }
        send(&app, "telemetry", &sample(), true).unwrap();
        assert_eq!(
            app.db()
                .unwrap()
                .query_row(
                    "SELECT count(*) FROM devices WHERE category='SENSOR'",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
        let sample = sample();
        send(&app, "telemetry", &sample, false).unwrap();
        send(&app, "telemetry", &sample, false).unwrap();
        assert_eq!(
            app.db()
                .unwrap()
                .query_row("SELECT count(*) FROM readings", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
    }
}
