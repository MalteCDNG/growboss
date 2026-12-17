use crate::{App, Error, Result, control, id, iso, name, now, parse_time, profiles, valid_key};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Deserialize;
use serde_json::{Value, json};

pub fn routes() -> Router<App> {
    Router::new()
        .route("/onboarding", get(onboarding))
        .route("/onboarding/complete", post(complete))
        .route("/plants", get(plants).post(create))
        .route("/plants/{id}", get(detail).patch(update).delete(remove))
        .route("/plants/{id}/readings", get(readings))
        .route("/nodes", get(nodes))
        .route("/nodes/{id}", get(get_node).patch(rename))
        .route("/devices/{id}", patch(update_device))
}

async fn onboarding(State(app): State<App>) -> Result<Json<Value>> {
    let stamp: Option<i64> = app
        .db()?
        .query_row("SELECT completed_at FROM setup WHERE id=1", [], |r| {
            r.get(0)
        })
        .optional()?;
    Ok(Json(
        json!({"completed":stamp.is_some(),"completedAt":stamp.map(iso)}),
    ))
}
async fn complete(State(app): State<App>) -> Result<Json<Value>> {
    app.db()?.execute(
        "INSERT OR IGNORE INTO setup(id,completed_at) VALUES(1,?)",
        [now()],
    )?;
    onboarding(State(app)).await
}

fn missing_plant() -> Error {
    Error::new(404, "PLANT_NOT_FOUND", "Pflanze nicht gefunden.")
}
fn missing_node() -> Error {
    Error::new(404, "NODE_NOT_FOUND", "Node nicht gefunden.")
}

fn device(r: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id":r.get::<_,String>("id")?, "nodeId":r.get::<_,String>("node_id")?,
        "deviceKey":r.get::<_,String>("device_key")?, "type":r.get::<_,String>("type")?,
        "category":r.get::<_,String>("category")?, "name":r.get::<_,String>("name")?,
        "enabled":r.get::<_,bool>("enabled")?, "metadata":r.get::<_,Value>("metadata")?
    }))
}

pub fn node(db: &Connection, node_id: &str) -> Result<Value> {
    let mut result=db.query_row("SELECT * FROM nodes WHERE id=? AND archived_at IS NULL",[node_id],|r|{
        Ok(json!({
            "id":node_id, "nodeKey":r.get::<_,String>("node_key")?, "displayName":r.get::<_,String>("display_name")?,
            "firmwareVersion":r.get::<_,Option<String>>("firmware_version")?,
            "lastSeenAt":r.get::<_,Option<i64>>("last_seen_at")?.map(iso),
            "status":r.get::<_,String>("status")?, "capabilities":r.get::<_,Value>("capabilities")?,
            "board":r.get::<_,Option<String>>("board")?, "hardware":r.get::<_,Option<Value>>("hardware")?
        }))
    }).optional()?.ok_or_else(missing_node)?;
    let mut devices = db.prepare_cached("SELECT * FROM devices WHERE node_id=? ORDER BY rowid")?;
    result["devices"] = Value::Array(
        devices
            .query_map([node_id], device)?
            .collect::<rusqlite::Result<_>>()?,
    );
    result["plant"] = db
        .query_row(
            "SELECT id,name FROM plants WHERE node_id=? AND archived_at IS NULL",
            [node_id],
            |r| Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?})),
        )
        .optional()?
        .unwrap_or_default();
    result["lightState"] = control::light_state(db, node_id)?;
    Ok(result)
}

async fn get_node(State(app): State<App>, Path(key): Path<String>) -> Result<Json<Value>> {
    let db = app.db()?;
    Ok(Json(node(&db, &key)?))
}
async fn rename(
    State(app): State<App>,
    Path(key): Path<String>,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    profiles::fields(&v, &["displayName"])?;
    let label = name(v["displayName"].as_str().ok_or_else(Error::bad)?)?;
    let db = app.db()?;
    if db.execute(
        "UPDATE nodes SET display_name=? WHERE id=? AND archived_at IS NULL",
        params![label, key],
    )? == 0
    {
        return Err(missing_node());
    }
    app.emit("node.updated");
    Ok(Json(node(&db, &key)?))
}

async fn update_device(
    State(app): State<App>,
    Path(key): Path<String>,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    profiles::fields(&v, &["name", "enabled", "calibrationMlPerSecond"])?;
    let mut db = app.db()?;
    let tx = db.transaction()?;
    let mut d=tx.query_row("SELECT d.* FROM devices d JOIN nodes n ON d.node_id=n.id WHERE d.id=? AND n.archived_at IS NULL",
        [&key],device).optional()?.ok_or_else(||Error::new(404,"DEVICE_NOT_FOUND","Gerät nicht gefunden."))?;
    if control::pending(&tx, d["nodeId"].as_str().ok_or_else(Error::internal)?)? {
        return Err(Error::pending());
    }
    if let Some(label) = v.get("name") {
        d["name"] = json!(name(label.as_str().ok_or_else(Error::bad)?)?)
    }
    if let Some(enabled) = v.get("enabled") {
        d["enabled"] = json!(enabled.as_bool().ok_or_else(Error::bad)?)
    }
    if let Some(rate) = v.get("calibrationMlPerSecond") {
        if d["type"] != "irrigation.pump" || !rate.as_f64().is_some_and(|x| x > 0. && x <= 1000.) {
            return Err(Error::bad());
        }
        d["metadata"]["calibrationMlPerSecond"] = rate.clone();
    }
    tx.execute(
        "UPDATE devices SET enabled=?, name=?, metadata=? WHERE id=?",
        params![
            d["enabled"].as_bool(),
            d["name"].as_str(),
            d["metadata"].to_string(),
            key
        ],
    )?;
    tx.commit()?;
    app.emit("node.updated");
    Ok(Json(d))
}

fn reading(row: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(
        json!({"id":row.get::<_,String>("id")?, "timestamp":iso(row.get("timestamp")?),
        "nodeId":row.get::<_,String>("node_id")?,"deviceId":row.get::<_,String>("device_id")?,
        "measurement":row.get::<_,String>("measurement")?,"value":row.get::<_,f64>("value")?,
        "unit":row.get::<_,String>("unit")?}),
    )
}
const MEASUREMENTS: [&str; 6] = [
    "soil_moisture",
    "temperature",
    "humidity",
    "water_level",
    "ec",
    "ph",
];

fn plant(db: &Connection, plant_id: &str) -> Result<Value> {
    let mut p=db.query_row("SELECT name,species,profile_key,node_id FROM plants WHERE id=? AND archived_at IS NULL",[plant_id],|r|
        Ok(json!({"id":plant_id,"name":r.get::<_,String>(0)?,"species":r.get::<_,String>(1)?,
            "profileKey":r.get::<_,String>(2)?,"nodeId":r.get::<_,Option<String>>(3)?,
            "node":null,"lightState":null,"latestReadings":[]}))).optional()?.ok_or_else(missing_plant)?;
    if let Some(n) = p["nodeId"].as_str() {
        let attached = node(db, n)?;
        // Find the last reading per active sensor with the covering unique
        // index. Even a disabled sensor with years of data costs no history scan.
        let mut q = db.prepare_cached(
            "SELECT r.* FROM devices d JOIN readings r ON r.rowid=(
               SELECT rowid FROM readings WHERE node_id=?1 AND device_id=d.id AND measurement=?2
               ORDER BY timestamp DESC LIMIT 1
             ) WHERE d.node_id=?1 AND d.enabled=1 AND d.category='SENSOR'
             ORDER BY r.timestamp DESC LIMIT 1",
        )?;
        let mut latest = Vec::with_capacity(6);
        for kind in MEASUREMENTS {
            if let Some(v) = q.query_row([n, kind], reading).optional()? {
                latest.push(v)
            }
        }
        p["latestReadings"] = Value::Array(latest);
        p["lightState"] = attached["lightState"].clone();
        p["node"] = attached;
    }
    p["lastIrrigation"] = control::last_irrigation(db, plant_id)?;
    Ok(p)
}

// Encode each row directly into the response. Avoid a second in-memory DOM for
// a full 200-plant listing. Chart responses are streamed separately.
pub(crate) fn json_rows(
    mut rows: rusqlite::Rows<'_>,
    f: impl Fn(&Row<'_>) -> Result<Value>,
) -> Result<Response> {
    let mut out = vec![b'['];
    while let Some(row) = rows.next()? {
        if out.len() > 1 {
            out.push(b',')
        }
        serde_json::to_writer(&mut out, &f(row)?)?;
    }
    out.push(b']');
    Ok(([(header::CONTENT_TYPE, "application/json")], out).into_response())
}
async fn nodes(State(app): State<App>) -> Result<Response> {
    let db = app.db()?;
    let mut q =
        db.prepare("SELECT id FROM nodes WHERE archived_at IS NULL ORDER BY node_key LIMIT 200")?;
    json_rows(q.query([])?, |r| node(&db, &r.get::<_, String>(0)?))
}
async fn plants(State(app): State<App>) -> Result<Response> {
    let db = app.db()?;
    let mut q =
        db.prepare("SELECT id FROM plants WHERE archived_at IS NULL ORDER BY rowid LIMIT 200")?;
    json_rows(q.query([])?, |r| plant(&db, &r.get::<_, String>(0)?))
}
async fn detail(State(app): State<App>, Path(key): Path<String>) -> Result<Json<Value>> {
    let db = app.db()?;
    Ok(Json(plant(&db, &key)?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Readings {
    from: Option<String>,
    to: Option<String>,
    measurement: Option<String>,
    limit: Option<u16>,
}
async fn readings(
    State(app): State<App>,
    Path(key): Path<String>,
    Query(q): Query<Readings>,
) -> Result<Response> {
    let from = q
        .from
        .as_deref()
        .map(parse_time)
        .transpose()?
        .unwrap_or_else(|| now() - 86_400_000);
    let to =
        q.to.as_deref()
            .map(parse_time)
            .transpose()?
            .unwrap_or(i64::MAX);
    let limit = q.limit.unwrap_or(500);
    if q.measurement
        .as_deref()
        .is_some_and(|m| !MEASUREMENTS.contains(&m))
        || from > to
        || !(1..=2000).contains(&limit)
    {
        return Err(Error::bad());
    }
    // Readings are append-only. Snapshot just the row IDs (at most 16 KB)
    // so a slow chart download never pins the WAL or holds the DB lock.
    let ids = {
        let db = app.db()?;
        let node: Option<String> = db
            .query_row(
                "SELECT node_id FROM plants WHERE id=? AND archived_at IS NULL",
                [key],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(missing_plant)?;
        let filter = if q.measurement.is_some() {
            "AND measurement=?5"
        } else {
            ""
        };
        let mut stmt = db.prepare_cached(&format!(
            "SELECT rowid FROM readings WHERE node_id=?1 AND timestamp BETWEEN ?2 AND ?3
             {filter} ORDER BY timestamp DESC, rowid ASC LIMIT ?4"
        ))?;
        let mut rows = if let Some(kind) = q.measurement {
            stmt.query(params![node, from, to, limit, kind])?
        } else {
            stmt.query(params![node, from, to, limit])?
        };
        let mut ids = Vec::with_capacity(limit as usize);
        while let Some(row) = rows.next()? {
            ids.push(row.get::<_, i64>(0)?)
        }
        ids
    };
    let stream =
        futures_util::stream::try_unfold((app, ids, true), |(app, mut ids, first)| async move {
            if ids.is_empty() && !first {
                return Ok::<_, Error>(None);
            }
            let mut chunk = Vec::with_capacity(8192);
            if first {
                chunk.push(b'[')
            }
            {
                let db = app.db()?;
                let mut stmt = db.prepare_cached("SELECT * FROM readings WHERE rowid=?")?;
                for i in 0..32 {
                    let Some(rowid) = ids.pop() else { break };
                    if !first || i != 0 {
                        chunk.push(b',')
                    }
                    let v = stmt.query_row([rowid], reading)?;
                    serde_json::to_writer(&mut chunk, &v)?;
                }
            }
            if ids.is_empty() {
                chunk.push(b']')
            }
            Ok(Some((chunk, (app, ids, false))))
        });
    Ok((
        [(header::CONTENT_TYPE, "application/json")],
        axum::body::Body::from_stream(stream),
    )
        .into_response())
}

fn save(app: &App, existing: Option<String>, body: Value) -> Result<Json<Value>> {
    profiles::fields(&body, &["name", "species", "nodeId", "profileKey"])?;
    let mut db = app.db()?;
    let tx = db.transaction()?;
    let mut v = if let Some(ref key) = existing {
        tx.query_row("SELECT name,species,profile_key,node_id FROM plants WHERE id=? AND archived_at IS NULL",[key],|r|
            Ok(json!({"name":r.get::<_,String>(0)?,"species":r.get::<_,String>(1)?,"profileKey":r.get::<_,String>(2)?,"nodeId":r.get::<_,Option<String>>(3)?})))
            .optional()?.ok_or_else(missing_plant)?
    } else {
        json!({"profileKey":"tomato","nodeId":null})
    };
    if let Some(old) = v["nodeId"].as_str()
        && control::pending(&tx, old)?
    {
        return Err(Error::pending());
    }
    for (k, value) in body.as_object().ok_or_else(Error::bad)? {
        v[k] = value.clone()
    }
    let label = name(v["name"].as_str().ok_or_else(Error::bad)?)?;
    let species = name(v["species"].as_str().ok_or_else(Error::bad)?)?;
    let profile = v["profileKey"]
        .as_str()
        .filter(|s| valid_key(s))
        .ok_or_else(Error::bad)?;
    if !tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM profiles WHERE key=? AND archived_at IS NULL)",
        [profile],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(profiles::missing());
    }
    let assignment = match &v["nodeId"] {
        Value::Null => None,
        Value::String(n) if uuid::Uuid::try_parse(n).is_ok() => {
            if !tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM nodes WHERE id=? AND archived_at IS NULL)",
                [n],
                |r| r.get::<_, bool>(0),
            )? {
                return Err(missing_node());
            }
            if control::pending(&tx, n)? {
                return Err(Error::pending());
            }
            Some(n)
        }
        _ => return Err(Error::bad()),
    };
    let is_new = existing.is_none();
    let key = existing.unwrap_or_else(id);
    tx.execute("INSERT INTO plants(id,name,species,profile_key,node_id) VALUES(?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name,species=excluded.species,profile_key=excluded.profile_key,node_id=excluded.node_id",
        params![key,label,species,profile,assignment])?;
    tx.commit()?;
    app.emit(if is_new {
        "plant.created"
    } else {
        "plant.updated"
    });
    Ok(Json(plant(&db, &key)?))
}

async fn create(State(app): State<App>, Json(v): Json<Value>) -> Result<(StatusCode, Json<Value>)> {
    Ok((StatusCode::CREATED, save(&app, None, v)?))
}
async fn update(
    State(app): State<App>,
    Path(key): Path<String>,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    save(&app, Some(key), v)
}
async fn remove(State(app): State<App>, Path(key): Path<String>) -> Result<StatusCode> {
    let mut db = app.db()?;
    let tx = db.transaction()?;
    control::archive(&tx, &key)?;
    tx.execute(
        "UPDATE plants SET archived_at=?,node_id=NULL WHERE id=?",
        params![now(), key],
    )?;
    tx.commit()?;
    app.emit("plant.deleted");
    Ok(StatusCode::NO_CONTENT)
}
