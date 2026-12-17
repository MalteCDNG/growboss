use super::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Rule {
    module: String,
    name: String,
    #[serde(default = "enabled")]
    enabled: bool,
    condition: Condition,
    action: Action,
    cooldown_seconds: i64,
}

fn enabled() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Condition {
    measurement: String,
    operator: String,
    threshold: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Action {
    #[serde(rename = "type")]
    kind: String,
    amount_ml: i64,
}

fn parse(db: &Connection, plant_id: &str, body: Value) -> Result<Rule> {
    let mut rule: Rule = serde_json::from_value(body)?;
    rule.name = rule.name.trim().to_owned();
    if rule.module != "irrigation"
        || rule.name.is_empty()
        || rule.name.chars().count() > 120
        || rule.condition.measurement != "soil_moisture"
        || rule.condition.operator != "lt"
        || !(0.0..=100.0).contains(&rule.condition.threshold)
        || rule.action.kind != "irrigation.dispense"
        || !(1..=1000).contains(&rule.action.amount_ml)
        || !(1..=604_800).contains(&rule.cooldown_seconds)
    {
        return Err(Error::bad());
    }
    if rule.action.amount_ml > irrigation::limits(db, plant_id)?.0 {
        return Err(Error::new(
            400,
            "IRRIGATION_LIMIT_EXCEEDED",
            "Die Menge überschreitet das Profillimit.",
        ));
    }
    Ok(rule)
}

fn rule_body(r: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "module":"irrigation", "name":r.get::<_,String>("name")?, "enabled":r.get::<_,bool>("enabled")?,
        "condition":{"measurement":"soil_moisture","operator":"lt","threshold":r.get::<_,f64>("threshold")?},
        "action":{"type":"irrigation.dispense","amountMl":r.get::<_,i64>("amount_ml")?},
        "cooldownSeconds":r.get::<_,i64>("cooldown_seconds")?
    }))
}

fn row(r: &Row<'_>) -> rusqlite::Result<Value> {
    let mut value = rule_body(r)?;
    value["id"] = r.get::<_, String>("id")?.into();
    value["plantId"] = r.get::<_, String>("plant_id")?.into();
    value["lastTriggeredAt"] = r
        .get::<_, Option<i64>>("last_triggered_at")?
        .map(iso)
        .into();
    value["createdAt"] = iso(r.get("created_at")?).into();
    value["updatedAt"] = iso(r.get("updated_at")?).into();
    Ok(value)
}

fn missing() -> Error {
    Error::new(404, "RULE_NOT_FOUND", "Regel nicht gefunden.")
}

pub(super) async fn list(State(app): State<App>, Path(plant_id): Path<String>) -> Result<Response> {
    let db = app.db()?;
    plant(&db, &plant_id)?;
    let mut stmt = db.prepare("SELECT * FROM rules WHERE plant_id=? ORDER BY created_at, rowid")?;
    json_rows(stmt.query([plant_id])?, |r| Ok(row(r)?))
}

pub(super) async fn create(
    State(app): State<App>,
    Path(plant_id): Path<String>,
    Json(body): Json<Value>,
) -> Result<(StatusCode, Json<Value>)> {
    let db = app.db()?;
    plant(&db, &plant_id)?;
    let rule = parse(&db, &plant_id, body)?;
    let rule_id = id();
    db.execute(
        "INSERT INTO rules(id,plant_id,name,enabled,threshold,amount_ml,cooldown_seconds,created_at,updated_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?8)",
        params![rule_id,plant_id,rule.name,rule.enabled,rule.condition.threshold,rule.action.amount_ml,rule.cooldown_seconds,now()]
    )?;
    app.emit("rule.created");
    Ok((
        StatusCode::CREATED,
        Json(db.query_row("SELECT * FROM rules WHERE id=?", [rule_id], row)?),
    ))
}

pub(super) async fn update(
    State(app): State<App>,
    Path(rule_id): Path<String>,
    Json(patch): Json<Value>,
) -> Result<Json<Value>> {
    let db = app.db()?;
    let (plant_id,mut body) = db.query_row(
        "SELECT r.* FROM rules r JOIN plants p ON r.plant_id=p.id WHERE r.id=? AND p.archived_at IS NULL",
        [&rule_id], |r| Ok((r.get::<_,String>("plant_id")?,rule_body(r)?))
    ).optional()?.ok_or_else(missing)?;
    // Replace complete nested objects. Null and unknown fields are invalid.
    let Value::Object(patch) = patch else {
        return Err(Error::bad());
    };
    body.as_object_mut().ok_or_else(Error::bad)?.extend(patch);
    let rule = parse(&db, &plant_id, body)?;
    db.execute(
        "UPDATE rules SET name=?,enabled=?,threshold=?,amount_ml=?,cooldown_seconds=?,updated_at=? WHERE id=?",
        params![rule.name,rule.enabled,rule.condition.threshold,rule.action.amount_ml,rule.cooldown_seconds,now(),rule_id]
    )?;
    app.emit("rule.updated");
    Ok(Json(db.query_row(
        "SELECT * FROM rules WHERE id=?",
        [rule_id],
        row,
    )?))
}

pub(super) async fn remove(
    State(app): State<App>,
    Path(rule_id): Path<String>,
) -> Result<StatusCode> {
    let db = app.db()?;
    let count = db.execute(
        "DELETE FROM rules WHERE id=? AND EXISTS(SELECT 1 FROM plants WHERE id=rules.plant_id AND archived_at IS NULL)", [rule_id]
    )?;
    if count == 0 {
        return Err(missing());
    }
    app.emit("rule.deleted");
    Ok(StatusCode::NO_CONTENT)
}

/// Invoked only for freshly inserted moisture readings after the telemetry
/// transaction commits. Keyset iteration keeps memory independent of rule count.
pub fn evaluate(app: &App, node_id: &str, timestamp: i64, moisture: f64) -> Result<()> {
    let time = now();
    if !(time - app.config.fresh_secs * 1000..=time).contains(&timestamp)
        || !(0.0..=100.0).contains(&moisture)
    {
        return Ok(());
    }
    let db = app.db()?;
    let mut cursor = 0i64;
    let mut stmt = db.prepare(
        "SELECT r.rowid,r.plant_id,r.id,r.amount_ml FROM rules r JOIN plants p ON p.id=r.plant_id
         WHERE p.node_id=?1 AND p.archived_at IS NULL AND r.enabled=1 AND r.threshold>?2
           AND (r.last_triggered_at IS NULL OR r.last_triggered_at<=?3-r.cooldown_seconds*1000)
           AND r.rowid>?4 ORDER BY r.rowid LIMIT 1",
    )?;
    loop {
        let next = stmt
            .query_row(params![node_id, moisture, time, cursor], |r| {
                Ok((
                    r.get(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get(3)?,
                ))
            })
            .optional()?;
        let Some((row_id, plant_id, rule_id, amount)) = next else {
            break;
        };
        cursor = row_id;
        match irrigation::dispatch(&db, app, &plant_id, amount, Some(&rule_id)) {
            Ok(()) => break,
            Err(error) => {
                // Debounce blocked attempts as well. If a reservation was
                // already written, do not try a second rule on this sample.
                let tx = db.unchecked_transaction()?;
                let changed = tx.execute(
                    "UPDATE rules SET last_triggered_at=?1 WHERE id=?2 AND
                     (last_triggered_at IS NULL OR last_triggered_at<=?1-cooldown_seconds*1000)",
                    params![time, rule_id],
                )?;
                if changed == 0 {
                    break;
                }
                Audit {
                    plant: Some(&plant_id),
                    node: node_id,
                    command: None,
                    rule: Some(&rule_id),
                }
                .record(
                    &tx,
                    "irrigation",
                    "action.failed",
                    json!({"code":error.code}),
                )?;
                tx.commit()?;
            }
        }
    }
    Ok(())
}
