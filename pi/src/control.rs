//! All actuator decisions are made against the live SQLite state, under the
//! database lock. Never hold a transaction open across a network operation.
use crate::{App, Error, Result, core::json_rows, id, iso, now};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    response::Response,
    routing::{get, patch, post, put},
};
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};

mod irrigation;
mod lighting;
mod rules;
#[cfg(test)]
mod tests;

pub use irrigation::last_irrigation;
pub use lighting::{invalidate_light, light_state};
pub use rules::evaluate;

pub fn routes() -> Router<App> {
    Router::new()
        .route("/plants/{id}/irrigate", post(irrigation::irrigate))
        .route("/plants/{id}/irrigation-events", get(irrigation::history))
        .route("/plants/{id}/audit-events", get(history))
        .route("/plants/{id}/light", put(lighting::set))
        .route(
            "/plants/{id}/light-schedule",
            get(lighting::get_schedule).put(lighting::save),
        )
        .route(
            "/plants/{id}/automation-rules",
            get(rules::list).post(rules::create),
        )
        .route(
            "/automation-rules/{id}",
            patch(rules::update).delete(rules::remove),
        )
}

fn conflict(code: &'static str) -> Error {
    Error::new(409, code, "Aktion durch eine Sicherheitsprüfung gesperrt.")
}

fn no_broker() -> Error {
    Error::new(
        503,
        "MQTT_PUBLISH_FAILED",
        "Der MQTT-Broker ist nicht erreichbar.",
    )
}

fn plant(db: &Connection, plant_id: &str) -> Result<Option<String>> {
    db.query_row(
        "SELECT node_id FROM plants WHERE id=? AND archived_at IS NULL",
        [plant_id],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(|| Error::new(404, "PLANT_NOT_FOUND", "Pflanze nicht gefunden."))
}

struct Actuator {
    node: String,
    key: String,
    calibration: Option<f64>,
}

fn actuator(db: &Connection, app: &App, plant_id: &str, kind: &str, time: i64) -> Result<Actuator> {
    let node = plant(db, plant_id)?.ok_or_else(|| conflict("NODE_NOT_ASSIGNED"))?;
    let key = db
        .query_row(
            "SELECT node_key FROM nodes WHERE id=? AND archived_at IS NULL AND status='ONLINE'
         AND last_seen_at BETWEEN ? AND ?",
            params![node, time - app.config.offline_secs * 1000, time],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(|| conflict("NODE_OFFLINE"))?;
    let (enabled, calibration): (bool, Option<f64>) = db.query_row(
        "SELECT enabled, json_extract(metadata,'$.calibrationMlPerSecond')
         FROM devices WHERE node_id=?1 AND type=?2 AND category='ACTUATOR'
         AND EXISTS (SELECT 1 FROM nodes n,json_each(n.capabilities) c WHERE n.id=?1 AND c.value=?2)",
        params![node,kind], |r| Ok((r.get(0)?,r.get(1)?))
    ).optional()?.ok_or_else(|| conflict("DEVICE_NOT_FOUND"))?;
    if !enabled {
        return Err(conflict("DEVICE_DISABLED"));
    }
    Ok(Actuator {
        node,
        key,
        calibration,
    })
}

pub fn pending(db: &Connection, node_id: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM irrigation WHERE node_id=?1 AND status IN ('PENDING','SENT'))
          OR EXISTS(SELECT 1 FROM lights WHERE node_id=?1 AND confirmed_at IS NULL
                    AND command_id IS NOT NULL AND expires_at>=?2)",
        params![node_id, now()],
        |r| r.get(0),
    )?)
}

/// Called from the archive transaction before the node is unassigned.
pub fn archive(db: &Connection, plant_id: &str) -> Result<()> {
    let node = plant(db, plant_id)?;
    if let Some(node_id) = &node
        && pending(db, node_id)?
    {
        return Err(conflict("COMMAND_PENDING"));
    }
    db.execute("UPDATE rules SET enabled=0 WHERE plant_id=?", [plant_id])?;
    db.execute(
        "UPDATE schedules SET enabled=0 WHERE plant_id=?",
        [plant_id],
    )?;
    db.execute(
        "INSERT INTO audit(id,timestamp,module,event,plant_id,node_id)
        VALUES(?,?,'core','plant.archived',?,?)",
        params![id(), now(), plant_id, node],
    )?;
    Ok(())
}

struct Audit<'a> {
    plant: Option<&'a str>,
    node: &'a str,
    command: Option<&'a str>,
    rule: Option<&'a str>,
}

impl Audit<'_> {
    fn record(&self, db: &Connection, module: &str, event: &str, details: Value) -> Result<()> {
        db.execute(
            "INSERT INTO audit(id,timestamp,module,event,plant_id,node_id,command_id,rule_id,details)
             VALUES(?,?,?,?,?,?,?,?,?)",
            params![id(),now(),module,event,self.plant,self.node,self.command,self.rule,details.to_string()]
        )?;
        Ok(())
    }
}

async fn history(State(app): State<App>, Path(plant_id): Path<String>) -> Result<Response> {
    let db = app.db()?;
    plant(&db, &plant_id)?;
    let mut q = db.prepare(
        "SELECT id,timestamp,module,event,node_id,command_id,rule_id,details FROM audit
         WHERE plant_id=? ORDER BY timestamp DESC, rowid DESC LIMIT 100",
    )?;
    json_rows(q.query([&plant_id])?, |r| {
        Ok(json!({
            "id": r.get::<_,String>(0)?, "timestamp": iso(r.get(1)?),
            "module": r.get::<_,String>(2)?, "event": r.get::<_,String>(3)?,
            "plantId": plant_id, "nodeId": r.get::<_,Option<String>>(4)?,
            "commandId": r.get::<_,Option<String>>(5)?, "ruleId": r.get::<_,Option<String>>(6)?,
            "details": r.get::<_,Value>(7)?
        }))
    })
}

/// The MQTT receiver validates the wire schema and owns this transaction.
/// Keep the topic identity check and the update in that same transaction.
pub fn result(db: &Connection, key: &str, event: &Value) -> Result<()> {
    let command = event["commandId"].as_str().ok_or_else(Error::bad)?;
    let success = event["success"].as_bool().ok_or_else(Error::bad)?;
    let payload = &event["payload"];
    match event["type"].as_str() {
        Some("irrigation.dispense.completed") => {
            irrigation::complete(db, key, command, success, payload)
        }
        Some("lighting.set.completed") => lighting::complete(db, key, command, success, payload),
        _ => Err(Error::bad()),
    }
}

/// A missed PUBACK is ambiguous. Never free a water reservation or replace a
/// terminal device result. A failed light keeps its original retry deadline.
pub fn delivery_failed(db: &Connection, command: &str) -> Result<()> {
    let tx = db.unchecked_transaction()?;
    let irrigation = tx.query_row(
        "UPDATE irrigation SET status='FAILED',completed_at=?,error_message='MQTT_PUBLISH_FAILED'
        WHERE command_id=? AND status IN ('PENDING','SENT') RETURNING plant_id,node_id,rule_id",
        params![now(), command],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        },
    ).optional()?;
    let reason = json!({"reason":"MQTT_PUBLISH_FAILED"});
    if let Some((plant, node, rule)) = irrigation {
        Audit {
            plant: Some(&plant),
            node: &node,
            command: Some(command),
            rule: rule.as_deref(),
        }
        .record(&tx, "irrigation", "action.failed", reason)?;
    } else if let Some(node) = tx
        .query_row(
            "UPDATE lights SET command_id=NULL
         WHERE command_id=? AND confirmed_at IS NULL RETURNING node_id",
            [command],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        let plant = tx
            .query_row(
                "SELECT id FROM plants WHERE node_id=? AND archived_at IS NULL",
                [&node],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        Audit {
            plant: plant.as_deref(),
            node: &node,
            command: Some(command),
            rule: None,
        }
        .record(&tx, "lighting", "action.failed", reason)?;
    }
    tx.commit()?;
    Ok(())
}

pub fn tick(app: &App) -> Result<()> {
    let db = app.db()?;
    let time = now();
    if irrigation::expire(&db, time)? {
        app.emit("irrigation.updated");
    }
    if app.connected() {
        lighting::tick(&db, app, time)?;
    }
    Ok(())
}
