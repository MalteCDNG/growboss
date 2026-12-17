//! ESP32 provisioning. A reservation is durable before dispatch; retries of
//! the same request ID never submit a second job or create new credentials.
mod credentials;
mod services;
mod validation;

use crate::{App, Error, Result, control, core, id, iso, now};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    response::Response,
    routing::{delete, get, post},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{env, time::Duration};
use validation::{Input, Network, uuid};

const INTERRUPTED: &str =
    "Die Build-Anforderung wurde unterbrochen. Bitte einen neuen Build anfordern.";
const FAILED: &str = "Der Firmware-Build ist fehlgeschlagen. Bitte die Konfiguration prüfen und einen neuen Build anfordern.";

pub fn routes() -> Router<App> {
    Router::new()
        .route("/node-setup", get(setup))
        .route("/hotspot", get(hotspot).post(configure))
        .route("/nodes/provision", post(provision))
        .route("/nodes/{id}/firmware", post(rebuild))
        .route("/nodes/{id}", delete(remove))
        .route("/firmware-builds/{id}", get(build))
        .route("/firmware-builds/{id}/download", get(download))
}

pub fn start(app: &App) -> Result<()> {
    // Network secrets are never persisted. A restart cannot resume dispatch.
    app.db()?.execute(
        "UPDATE builds SET status='FAILED',finished_at=?,error_message=? WHERE status='QUEUED'",
        params![now(), INTERRUPTED],
    )?;
    let app = app.clone();
    tokio::spawn(async move {
        loop {
            if poll(&app).await.is_err() {
                eprintln!("Firmware-Statusabfrage fehlgeschlagen.");
            }
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    });
    Ok(())
}

fn mqtt_defaults() -> (String, u16) {
    let host = env::var("NODE_MQTT_HOST")
        .unwrap_or_default()
        .trim()
        .to_owned();
    let port = env::var("NODE_MQTT_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .filter(|p| *p > 0)
        .unwrap_or(1883);
    (host, port)
}

async fn setup() -> Json<Value> {
    let (available, hotspot) = tokio::join!(services::available(), services::hotspot());
    let (host, port) = mqtt_defaults();
    Json(json!({
        "boards":[{"id":"esp32","name":"ESP32 DevKit / WROOM"},{"id":"esp32c3","name":"ESP32-C3"},{"id":"esp32s3","name":"ESP32-S3"}],
        "builder":{"available":available,"message":(!available).then_some("Der Firmware-Builder ist nicht erreichbar oder nicht eingerichtet.")},
        "hotspot":hotspot,"mqtt":{"hostSuggestion":host,"port":port}
    }))
}

async fn hotspot() -> Json<Value> {
    Json(services::hotspot().await)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Hotspot {
    ssid: String,
    password: String,
}

async fn configure(Json(body): Json<Value>) -> Result<Json<Value>> {
    let input: Hotspot = serde_json::from_value(body)?;
    if !validation::check_wifi(&input.ssid, &input.password, false) {
        return Err(Error::bad());
    }
    services::hotspot_credentials(Some(&json!({"ssid":input.ssid,"password":input.password})))
        .await?;
    Ok(hotspot().await)
}

fn node_missing() -> Error {
    Error::new(404, "NODE_NOT_FOUND", "Node nicht gefunden.")
}

fn node_key(db: &Connection, node: &str) -> Result<String> {
    db.query_row(
        "SELECT node_key FROM nodes WHERE id=? AND archived_at IS NULL",
        [node],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(node_missing)
}

fn project(db: &Connection, build: &str) -> Result<Value> {
    db.query_row(
        "SELECT b.node_id,b.board,b.status,b.created_at,b.finished_at,b.error_message
        FROM builds b JOIN nodes n ON n.id=b.node_id WHERE b.id=? AND n.archived_at IS NULL",
        [build],
        |row| {
            let status: String = row.get(2)?;
            Ok(json!({
                "id":build, "nodeId":row.get::<_,String>(0)?, "board":row.get::<_,String>(1)?,
                "status":status, "createdAt":iso(row.get(3)?),
                "finishedAt":row.get::<_,Option<i64>>(4)?.map(iso),
                "errorMessage":row.get::<_,Option<String>>(5)?,
                "downloadUrl":(status=="READY").then(||format!("/firmware-builds/{build}/download"))
            }))
        },
    )
    .optional()?
    .ok_or_else(|| {
        Error::new(
            404,
            "FIRMWARE_BUILD_NOT_FOUND",
            "Firmware-Build nicht gefunden.",
        )
    })
}

type Accepted = (StatusCode, Json<Value>);
fn response(db: &Connection, node: &str, build: &str) -> Result<Accepted> {
    Ok((
        StatusCode::ACCEPTED,
        Json(json!({"node":core::node(db,node)?,"build":project(db,build)?})),
    ))
}

fn replay(db: &Connection, request: &str, target: Option<&str>) -> Result<Option<Accepted>> {
    let previous: Option<(String, String, String)> = db
        .query_row(
            "SELECT id,node_id,request_kind FROM builds WHERE request_id=?",
            [request],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((build, node, kind)) = previous else {
        return Ok(None);
    };
    if (kind == "REBUILD") != target.is_some() || target.is_some_and(|t| t != node) {
        return Err(Error::new(
            409,
            "REQUEST_ID_CONFLICT",
            "Die requestId gehört zu einem anderen Auftrag.",
        ));
    }
    response(db, &node, &build).map(Some)
}

async fn provision(State(app): State<App>, Json(body): Json<Value>) -> Result<Accepted> {
    submit(app, Input::parse(body)?, None).await
}

async fn rebuild(
    State(app): State<App>,
    Path(node): Path<String>,
    Json(body): Json<Value>,
) -> Result<Accepted> {
    uuid(&node)?;
    submit(app, Input::parse(body)?, Some(&node)).await
}

struct Reservation {
    node: String,
    key: String,
    build: String,
}

// A change of credentials restarts the dedicated broker to drop revoked
// sessions. Do not interrupt an active watering on any other node.
fn check_broker_restart(db: &Connection) -> Result<()> {
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM irrigation WHERE status IN ('PENDING','SENT'))",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(Error::pending());
    }
    Ok(())
}

fn reserve(db: &mut Connection, input: &Input, target: Option<&str>) -> Result<Reservation> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let (node, key, kind) = if let Some(node) = target {
        let key = node_key(&tx, node)?;
        tx.execute(
            "UPDATE nodes SET display_name=?,board=?,hardware=? WHERE id=?",
            params![input.display_name, input.board, input.hardware, node],
        )?;
        (node.to_owned(), key, "REBUILD")
    } else {
        check_broker_restart(&tx)?;
        let node = id();
        let key = format!("GB-{:016X}", rand::random::<u64>());
        tx.execute(
            "INSERT INTO nodes(id,node_key,display_name,board,hardware) VALUES(?,?,?,?,?)",
            params![node, key, input.display_name, input.board, input.hardware],
        )?;
        (node, key, "PROVISION")
    };
    let build = id();
    tx.execute("INSERT INTO builds(id,request_id,node_id,board,request_kind,created_at) VALUES(?,?,?,?,?,?)",
        params![build,input.request_id,node,input.board,kind,now()])?;
    tx.execute("INSERT INTO audit(id,timestamp,module,event,node_id,details) VALUES(?,?,'firmware','build.requested',?,?)",
        params![id(),now(),node,json!({"buildId":build,"board":input.board,"kind":kind})])?;
    tx.commit()?;
    Ok(Reservation { node, key, build })
}

async fn submit(app: App, input: Input, target: Option<&str>) -> Result<Accepted> {
    let dir = credentials::directory();
    let password = {
        let db = app.db()?;
        if let Some(result) = replay(&db, &input.request_id, target)? {
            return Ok(result);
        }
        target
            .map(|node| credentials::read(&dir, &node_key(&db, node)?))
            .transpose()?
    };
    if !services::available().await {
        return Err(Error::new(
            503,
            "FIRMWARE_BUILDER_UNAVAILABLE",
            "Der Firmware-Builder ist nicht erreichbar oder nicht eingerichtet.",
        ));
    }
    let (default_host, default_port) = mqtt_defaults();
    let (wifi, host, port) = match &input.network {
        Network::Hotspot {} => {
            let v = services::hotspot_credentials(None).await?;
            (
                json!({"ssid":v["ssid"],"password":v["password"]}),
                v["address"].as_str().ok_or_else(Error::bad)?.to_owned(),
                default_port,
            )
        }
        Network::Wifi {
            ssid,
            password,
            mqtt_host,
            mqtt_port,
        } => (
            json!({"ssid":ssid,"password":password}),
            mqtt_host.clone().unwrap_or(default_host),
            mqtt_port.unwrap_or(default_port),
        ),
    };
    let host = validation::check_host(&host)?;
    let Reservation { node, key, build } = {
        let mut db = app.db()?;
        // A parallel request may have completed while we were talking to the host.
        if let Some(result) = replay(&db, &input.request_id, target)? {
            return Ok(result);
        }
        reserve(&mut db, &input, target)?
    };
    app.emit("node.updated");
    let dispatch = async {
        let password = match password {
            Some(p) => p,
            None => credentials::create(&dir, &key)?,
        };
        let payload = json!({
            "id":build,"board":input.board,"nodeKey":key,"displayName":input.display_name,
            "hardware":input.hardware,"wifi":wifi,
            "mqtt":{"host":host,"port":port,"username":key,"password":password}
        });
        services::build_status(&build, Some(&payload)).await
    }
    .await;
    apply(&app, &build, dispatch.unwrap_or("FAILED"), FAILED)?;
    let db = app.db()?;
    response(&db, &node, &build)
}

fn apply(app: &App, build: &str, status: &str, reason: &str) -> Result<()> {
    let finished = matches!(status, "READY" | "FAILED").then(now);
    let changed = app.db()?.execute(
        "UPDATE builds SET status=?1,finished_at=?2,error_message=?3
          WHERE id=?4 AND status IN ('QUEUED','BUILDING') AND status<>?1",
        params![
            status,
            finished,
            (status == "FAILED").then_some(reason),
            build
        ],
    )?;
    if changed > 0 {
        app.emit("firmware.updated");
    }
    Ok(())
}

async fn refresh(app: &App, build: &str) -> Result<()> {
    match services::build_status(build, None).await {
        Ok(status) => apply(app, build, status, FAILED),
        Err(e) if e.code == "FIRMWARE_BUILD_LOST" => apply(
            app,
            build,
            "FAILED",
            "Der Builder kennt den Auftrag nicht mehr. Bitte einen neuen Build anfordern.",
        ),
        Err(_) => Ok(()), // a short outage does not lose the job
    }
}

async fn poll(app: &App) -> Result<()> {
    let ids = {
        let db = app.db()?;
        // Also expire QUEUED if a client disconnects during dispatch without a restart.
        let interrupted = db.execute(
            "UPDATE builds SET status='FAILED',finished_at=?1,error_message=?2
            WHERE status='QUEUED' AND created_at<?1-60000",
            params![now(), INTERRUPTED],
        )?;
        let expired=db.execute("UPDATE builds SET status='FAILED',finished_at=?1,error_message=?2
            WHERE status='BUILDING' AND created_at<?1-1800000",
            params![now(),"Der Build wurde innerhalb von 30 Minuten nicht abgeschlossen. Bitte einen neuen Build anfordern."])?;
        if expired + interrupted > 0 {
            app.emit("firmware.updated");
        }
        let mut query = db.prepare(
            "SELECT id FROM builds WHERE status='BUILDING' ORDER BY created_at LIMIT 50",
        )?;
        query
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    for build in ids {
        refresh(app, &build).await?;
    }
    Ok(())
}

async fn get_build(app: &App, build: &str) -> Result<Value> {
    uuid(build)?;
    let v = {
        let db = app.db()?;
        project(&db, build)?
    };
    if v["status"] != "BUILDING" {
        return Ok(v);
    }
    refresh(app, build).await?;
    let db = app.db()?;
    project(&db, build)
}

async fn build(State(app): State<App>, Path(build): Path<String>) -> Result<Json<Value>> {
    get_build(&app, &build).await.map(Json)
}

async fn download(State(app): State<App>, Path(build): Path<String>) -> Result<Response> {
    if get_build(&app, &build).await?["status"] != "READY" {
        return Err(Error::new(
            409,
            "FIRMWARE_BUILD_NOT_READY",
            "Das Firmware-Archiv ist noch nicht verfügbar.",
        ));
    }
    let response = services::download(&build).await?;
    // The node could have been removed while the compiler opened the file.
    let db = app.db()?;
    project(&db, &build)?;
    Ok(response)
}

fn archive(db: &mut Connection, node: &str, dir: &std::path::Path) -> Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let (key,archived,managed):(String,bool,bool)=tx.query_row(
        "SELECT node_key,archived_at IS NOT NULL,
         EXISTS(SELECT 1 FROM builds WHERE node_id=?1 AND request_kind='PROVISION') FROM nodes WHERE id=?1",
        [node],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?.ok_or_else(node_missing)?;
    if !managed {
        return Err(Error::new(
            409,
            "NODE_NOT_MANAGED",
            "Nur in dieser Installation eingerichtete Nodes können entfernt werden.",
        ));
    }
    if !archived {
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM plants WHERE node_id=? AND archived_at IS NULL)",
            [node],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(Error::new(
                409,
                "NODE_ASSIGNED",
                "Bitte zuerst die Pflanzenzuordnung aufheben.",
            ));
        }
        check_broker_restart(&tx)?;
        if control::pending(&tx, node)? {
            return Err(Error::new(
                409,
                "COMMAND_PENDING",
                "Bitte zuerst den laufenden Befehl abwarten.",
            ));
        }
        if tx.query_row("SELECT EXISTS(SELECT 1 FROM builds WHERE node_id=? AND status IN ('QUEUED','BUILDING'))",[node],|r|r.get::<_,bool>(0))? {
            return Err(Error::new(409,"FIRMWARE_BUILD_PENDING","Bitte zuerst den laufenden Firmware-Build abwarten."));
        }
        tx.execute(
            "UPDATE nodes SET archived_at=?,status='OFFLINE' WHERE id=?",
            params![now(), node],
        )?;
        tx.execute("INSERT INTO audit(id,timestamp,module,event,node_id) VALUES(?,?,'core','node.archived',?)",params![id(),now(),node])?;
    }
    credentials::revoke(dir, &key, || {
        tx.commit()?;
        Ok(())
    })
}

async fn remove(State(app): State<App>, Path(node): Path<String>) -> Result<StatusCode> {
    uuid(&node)?;
    archive(&mut *app.db()?, &node, &credentials::directory())?;
    app.emit("node.deleted");
    // All downloads are blocked locally. Retry best-effort cleanup on repeated DELETE.
    let builds = {
        let db = app.db()?;
        let mut stmt =
            db.prepare("SELECT id FROM builds WHERE node_id=? ORDER BY created_at DESC LIMIT 100")?;
        stmt.query_map([node], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    tokio::spawn(async move {
        for build in builds {
            if !services::builder("DELETE", &format!("/builds/{build}"), None)
                .await
                .is_ok_and(|r| r.status() == 204)
            {
                eprintln!("Privates Firmware-Archiv konnte nicht entfernt werden.");
            }
        }
    });
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests;
