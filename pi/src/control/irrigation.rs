use super::*;

const LIMIT: &str = "IRRIGATION_LIMIT_EXCEEDED";
const DAY: i64 = 86_400_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Water {
    amount_ml: i64,
}

pub(super) async fn irrigate(
    State(app): State<App>,
    Path(plant_id): Path<String>,
    Json(input): Json<Water>,
) -> Result<(StatusCode, Json<Value>)> {
    if !(1..=1000).contains(&input.amount_ml) {
        return Err(Error::bad());
    }
    let db = app.db()?;
    dispatch(&db, &app, &plant_id, input.amount_ml, None)?;
    Ok((StatusCode::ACCEPTED, Json(last_irrigation(&db, &plant_id)?)))
}

pub(super) struct Reservation {
    pump: Actuator,
    command: String,
    duration: i64,
}

pub(super) fn limits(db: &Connection, plant_id: &str) -> Result<(i64, i64, i64)> {
    Ok(db.query_row(
        "SELECT json_extract(definition,'$.irrigation.limits.maxPerCycleMl'),
                json_extract(definition,'$.irrigation.limits.maxPerDayMl'),
                json_extract(definition,'$.irrigation.limits.minimumIntervalMinutes')
         FROM profiles f JOIN plants p ON p.profile_key=f.key
         WHERE p.id=? AND p.archived_at IS NULL AND f.archived_at IS NULL",
        [plant_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?)
}

fn check_limits(
    db: &Connection,
    app: &App,
    plant_id: &str,
    pump: &Actuator,
    amount: i64,
    time: i64,
) -> Result<i64> {
    let tank: Option<(i64, f64)> = db
        .query_row(
            "SELECT r.timestamp,r.value FROM devices d JOIN readings r ON r.rowid=(
              SELECT rowid FROM readings WHERE node_id=?1 AND device_id=d.id AND measurement='water_level'
              ORDER BY timestamp DESC LIMIT 1
            ) WHERE d.node_id=?1 AND d.enabled=1 AND d.category='SENSOR'
            ORDER BY r.timestamp DESC LIMIT 1",
            [&pump.node],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((_, level)) =
        tank.filter(|(stamp, _)| (time - app.config.fresh_secs * 1000..=time).contains(stamp))
    else {
        return Err(conflict("TANK_STATUS_UNKNOWN"));
    };
    if level <= app.config.tank_min {
        return Err(conflict("TANK_EMPTY"));
    }

    // Count the larger of the reservation and the reported volume, including
    // failed deliveries and timeouts. Never hydrate the full day's history.
    let used: f64 = db.query_row(
        "SELECT total(max(requested_ml,coalesce(actual_ml,0))) FROM irrigation
         WHERE node_id=? AND started_at>=?",
        params![pump.node, time - DAY],
        |r| r.get(0),
    )?;
    let (cycle, daily, pause_minutes) = limits(db, plant_id)?;
    if !(1..=1000).contains(&amount) || amount > cycle || used + amount as f64 > daily as f64 {
        return Err(conflict(LIMIT));
    }
    let pending: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM irrigation WHERE node_id=? AND status IN ('PENDING','SENT'))",
        [&pump.node],
        |r| r.get(0),
    )?;
    if pending {
        return Err(conflict("COMMAND_PENDING"));
    }
    // A profile may require a pause longer than the rolling budget window.
    let last: Option<i64> = db.query_row(
        "SELECT max(started_at) FROM irrigation WHERE node_id=?",
        [&pump.node],
        |r| r.get(0),
    )?;
    if last.is_some_and(|last| time.saturating_sub(last) < pause_minutes.saturating_mul(60_000)) {
        return Err(conflict("COOLDOWN_ACTIVE"));
    }
    let maximum = app.config.max_pump_secs;
    let duration = match pump.calibration {
        Some(rate) if rate > 0.0 => (amount as f64 / rate * 1.2).ceil() as i64,
        Some(_) => return Err(conflict(LIMIT)),
        None => maximum,
    };
    if !(1..=maximum).contains(&duration) {
        return Err(conflict(LIMIT));
    }
    Ok(duration)
}

pub(super) fn reserve(
    db: &Connection,
    app: &App,
    plant_id: &str,
    amount: i64,
    rule: Option<&str>,
    time: i64,
) -> Result<Reservation> {
    let tx = rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate)?;
    let pump = actuator(&tx, app, plant_id, "irrigation.pump", time)?;
    let duration = check_limits(&tx, app, plant_id, &pump, amount, time)?;
    let command = id();
    let audit = Audit {
        plant: Some(plant_id),
        node: &pump.node,
        command: Some(&command),
        rule,
    };
    if let Some(rule_id) = rule {
        let changed = tx.execute(
            "UPDATE rules SET last_triggered_at=?1 WHERE id=?2 AND plant_id=?3 AND enabled=1 AND amount_ml=?4
             AND (last_triggered_at IS NULL OR last_triggered_at<=?1-cooldown_seconds*1000)",
            params![time,rule_id,plant_id,amount]
        )?;
        if changed != 1 {
            return Err(conflict("RULE_DISABLED"));
        }
        audit.record(&tx, "irrigation", "rule.triggered", json!({}))?;
    }
    let source = if rule.is_some() {
        "AUTOMATION"
    } else {
        "MANUAL"
    };
    // Mark SENT before handing off to MQTT. A crash here must never cause a
    // re-send or free the water reservation on restart.
    tx.execute(
        "INSERT INTO irrigation(id,command_id,plant_id,node_id,requested_ml,source,status,
         started_at,sent_at,max_duration_seconds,expires_at,rule_id)
         VALUES(?1,?2,?3,?4,?5,?6,'SENT',?7,?7,?8,?9,?10)",
        params![
            id(),
            command,
            plant_id,
            pump.node,
            amount,
            source,
            time,
            duration,
            time + app.config.timeout_secs * 1000,
            rule
        ],
    )?;
    audit.record(
        &tx,
        "irrigation",
        "action.planned",
        json!({"amountMl":amount,"maxDurationSeconds":duration}),
    )?;
    tx.commit()?;
    Ok(Reservation {
        pump,
        command,
        duration,
    })
}

pub(super) fn dispatch(
    db: &Connection,
    app: &App,
    plant_id: &str,
    amount: i64,
    rule: Option<&str>,
) -> Result<()> {
    if !app.connected() {
        return Err(no_broker());
    }
    let Reservation {
        pump,
        command,
        duration,
    } = reserve(db, app, plant_id, amount, rule, now())?;
    let audit = Audit {
        plant: Some(plant_id),
        node: &pump.node,
        command: Some(&command),
        rule,
    };
    let message = json!({
        "type":"irrigation.dispense","commandId": command,
        "payload":{"amountMl":amount,"maxDurationSeconds":duration}
    });
    let sent = app.publish(&pump.key, &message);
    if sent.is_err() {
        delivery_failed(db, &command)?;
    } else {
        audit.record(db, "irrigation", "command.sent", json!({}))?;
    }
    app.emit("irrigation.updated");
    sent
}

pub(super) fn complete(
    db: &Connection,
    key: &str,
    command: &str,
    success: bool,
    payload: &Value,
) -> Result<()> {
    let time = now();
    let event = db.query_row(
        "SELECT i.plant_id,i.node_id,i.rule_id,i.requested_ml FROM irrigation i JOIN nodes n ON n.id=i.node_id
         WHERE n.node_key=? AND n.archived_at IS NULL AND i.command_id=?
         AND i.status IN ('PENDING','SENT') AND i.expires_at>=?",
        params![key,command,time], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,
            r.get::<_,Option<String>>(2)?,r.get::<_,f64>(3)?))
    ).optional()?;
    let Some((plant_id, node, rule, amount)) = event else {
        return Ok(());
    };
    let actual = payload["actualMl"].as_f64();
    let requested = payload["requestedMl"].as_f64();
    if requested.is_some_and(|ml| ml != amount)
        || (success && (actual.is_none() || requested.is_none()))
    {
        return Err(conflict("INVALID_COMMAND_RESULT"));
    }
    let excess = actual.is_some_and(|ml| ml > amount);
    let ok = success && !excess;
    let error = if ok {
        None
    } else if excess {
        Some("Der Node meldete mehr Wasser als angefordert.")
    } else {
        Some(
            payload["errorMessage"]
                .as_str()
                .unwrap_or("Der Node hat die Bewässerung abgelehnt."),
        )
    };
    let status = if ok { "COMPLETED" } else { "FAILED" };
    let changed = db.execute(
        "UPDATE irrigation SET status=?,actual_ml=?,completed_at=?,error_message=?
         WHERE command_id=? AND status IN ('PENDING','SENT') AND expires_at>=?",
        params![status, actual, time, error, command, time],
    )?;
    if changed == 1 {
        Audit {
            plant: Some(&plant_id),
            node: &node,
            command: Some(command),
            rule: rule.as_deref(),
        }
        .record(
            db,
            "irrigation",
            if ok {
                "action.confirmed"
            } else {
                "action.failed"
            },
            json!({"success":ok,"actualMl":actual}),
        )?;
    }
    Ok(())
}

pub(super) fn expire(db: &Connection, time: i64) -> Result<bool> {
    let tx = db.unchecked_transaction()?;
    let changed = {
        let mut stmt = tx.prepare(
            "UPDATE irrigation SET status='TIMED_OUT',completed_at=?1,error_message='COMMAND_TIMEOUT'
             WHERE command_id IN (SELECT command_id FROM irrigation WHERE status IN ('PENDING','SENT')
             AND expires_at<?1 LIMIT 100) RETURNING plant_id,node_id,command_id,rule_id"
        )?;
        let mut rows = stmt.query([time])?;
        let mut changed = false;
        while let Some(row) = rows.next()? {
            changed = true;
            Audit {
                plant: Some(&row.get::<_, String>(0)?),
                node: &row.get::<_, String>(1)?,
                command: Some(&row.get::<_, String>(2)?),
                rule: row.get::<_, Option<String>>(3)?.as_deref(),
            }
            .record(
                &tx,
                "irrigation",
                "action.failed",
                json!({"reason":"COMMAND_TIMEOUT"}),
            )?;
        }
        changed
    };
    tx.commit()?;
    Ok(changed)
}

fn event(r: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id":r.get::<_,String>("id")?, "plantId":r.get::<_,String>("plant_id")?,
        "nodeId":r.get::<_,String>("node_id")?, "commandId":r.get::<_,String>("command_id")?,
        "requestedMl":r.get::<_,i64>("requested_ml")?, "actualMl":r.get::<_,Option<f64>>("actual_ml")?,
        "source":r.get::<_,String>("source")?, "status":r.get::<_,String>("status")?,
        "startedAt":iso(r.get("started_at")?), "sentAt":r.get::<_,Option<i64>>("sent_at")?.map(iso),
        "completedAt":r.get::<_,Option<i64>>("completed_at")?.map(iso),
        "errorMessage":r.get::<_,Option<String>>("error_message")?,
        "maxDurationSeconds":r.get::<_,i64>("max_duration_seconds")?,
        "expiresAt":iso(r.get("expires_at")?), "ruleId":r.get::<_,Option<String>>("rule_id")?,
    }))
}

const EVENTS: &str = "SELECT * FROM irrigation WHERE plant_id=? ORDER BY started_at DESC LIMIT ?";

pub fn last_irrigation(db: &Connection, plant_id: &str) -> Result<Value> {
    Ok(db
        .query_row(EVENTS, params![plant_id, 1], event)
        .optional()?
        .unwrap_or(Value::Null))
}

pub(super) async fn history(
    State(app): State<App>,
    Path(plant_id): Path<String>,
) -> Result<Response> {
    let db = app.db()?;
    plant(&db, &plant_id)?;
    let mut stmt = db.prepare(EVENTS)?;
    json_rows(stmt.query(params![plant_id, 100])?, |r| Ok(event(r)?))
}
