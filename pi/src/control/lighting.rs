use super::*;
use chrono::{DateTime, Timelike};
use chrono_tz::Tz;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Light {
    on: bool,
    brightness_percent: u8,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Schedule {
    enabled: bool,
    start_time: String,
    end_time: String,
    brightness_percent: u8,
    timezone: String,
}

fn minutes(hhmm: &str) -> Result<u32> {
    let [h1, h2, b':', m1, m2] = *hhmm.as_bytes() else {
        return Err(Error::bad());
    };
    if ![h1, h2, m1, m2].iter().all(u8::is_ascii_digit) {
        return Err(Error::bad());
    }
    let hour = (h1 - b'0') * 10 + h2 - b'0';
    let minute = (m1 - b'0') * 10 + m2 - b'0';
    if hour >= 24 || minute >= 60 {
        return Err(Error::bad());
    }
    Ok(hour as u32 * 60 + minute as u32)
}

impl Schedule {
    fn is_on(&self, time: i64) -> Result<bool> {
        let start = minutes(&self.start_time)?;
        let end = minutes(&self.end_time)?;
        let tz: Tz = self.timezone.parse().map_err(|_| Error::bad())?;
        if self.brightness_percent > 100 || start == end || self.timezone.len() > 100 {
            return Err(Error::bad());
        }
        let local = DateTime::from_timestamp_millis(time)
            .ok_or_else(Error::bad)?
            .with_timezone(&tz);
        let minute = local.hour() * 60 + local.minute();
        Ok(if start < end {
            (start..end).contains(&minute)
        } else {
            minute >= start || minute < end
        })
    }
}

fn schedule(db: &Connection, plant_id: &str) -> Result<Value> {
    Ok(db.query_row(
        "SELECT id,enabled,start_time,end_time,brightness_percent,timezone,updated_at FROM schedules WHERE plant_id=?",
        [plant_id], |r| Ok(json!({
            "id":r.get::<_,String>(0)?, "plantId":plant_id, "enabled":r.get::<_,bool>(1)?,
            "startTime":r.get::<_,String>(2)?, "endTime":r.get::<_,String>(3)?,
            "brightnessPercent":r.get::<_,u8>(4)?, "timezone":r.get::<_,String>(5)?,
            "updatedAt":iso(r.get(6)?),
        }))
    ).optional()?.unwrap_or(Value::Null))
}

pub(super) async fn get_schedule(
    State(app): State<App>,
    Path(plant_id): Path<String>,
) -> Result<Json<Value>> {
    let db = app.db()?;
    plant(&db, &plant_id)?;
    Ok(Json(schedule(&db, &plant_id)?))
}

pub(super) async fn save(
    State(app): State<App>,
    Path(plant_id): Path<String>,
    Json(plan): Json<Schedule>,
) -> Result<Json<Value>> {
    let db = app.db()?;
    plant(&db, &plant_id)?;
    let time = now();
    let on = plan.is_on(time)?;
    db.execute(
        "INSERT INTO schedules(id,plant_id,enabled,start_time,end_time,brightness_percent,timezone,updated_at)
         VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(plant_id) DO UPDATE SET enabled=excluded.enabled,
         start_time=excluded.start_time,end_time=excluded.end_time,brightness_percent=excluded.brightness_percent,
         timezone=excluded.timezone,updated_at=excluded.updated_at",
        params![id(),plant_id,plan.enabled,plan.start_time,plan.end_time,plan.brightness_percent,plan.timezone,time]
    )?;
    app.emit("light.schedule.updated");
    if plan.enabled && app.connected() {
        // Saving a plan succeeds even if no actuator is available yet.
        let _ = dispatch(
            &db,
            &app,
            &plant_id,
            Light {
                on,
                brightness_percent: plan.brightness_percent,
            },
            false,
        );
    }
    Ok(Json(schedule(&db, &plant_id)?))
}

pub(super) async fn set(
    State(app): State<App>,
    Path(plant_id): Path<String>,
    Json(input): Json<Light>,
) -> Result<(StatusCode, Json<Value>)> {
    if input.brightness_percent > 100 {
        return Err(Error::bad());
    }
    let db = app.db()?;
    let node = dispatch(&db, &app, &plant_id, input, true)?;
    Ok((StatusCode::ACCEPTED, Json(light_state(&db, &node)?)))
}

pub fn invalidate_light(db: &Connection, node_id: &str) -> Result<()> {
    db.execute("UPDATE lights SET confirmed_at=NULL,command_id=NULL,updated_at=0,expires_at=0 WHERE node_id=?", [node_id])?;
    Ok(())
}

pub fn light_state(db: &Connection, node_id: &str) -> Result<Value> {
    Ok(db.query_row(
        "SELECT is_on,brightness_percent,command_id,confirmed_at,updated_at FROM lights WHERE node_id=?",
        [node_id], |r| Ok(json!({
            "nodeId":node_id, "on":r.get::<_,bool>(0)?, "brightnessPercent":r.get::<_,u8>(1)?,
            "commandId":r.get::<_,Option<String>>(2)?, "confirmedAt":r.get::<_,Option<i64>>(3)?.map(iso),
            "updatedAt":iso(r.get(4)?)
        }))
    ).optional()?.unwrap_or(Value::Null))
}

fn dispatch(
    db: &Connection,
    app: &App,
    plant_id: &str,
    input: Light,
    manual: bool,
) -> Result<String> {
    let time = now();
    let light = actuator(db, app, plant_id, "lighting.light", time)?;
    let brightness = if input.on {
        input.brightness_percent
    } else {
        0
    };
    if !manual && db.query_row(
        "SELECT EXISTS(SELECT 1 FROM lights WHERE node_id=? AND is_on=? AND brightness_percent=?
         AND (confirmed_at IS NOT NULL OR expires_at>=?))",
        params![light.node,input.on,brightness,time],|r|r.get::<_,bool>(0)
    )? {
        return Ok(light.node);
    }
    if !app.connected() {
        return Err(no_broker());
    }
    let command = id();
    db.execute(
        "INSERT INTO lights(node_id,is_on,brightness_percent,command_id,confirmed_at,updated_at,expires_at)
         VALUES(?,?,?,?,NULL,?,?) ON CONFLICT(node_id) DO UPDATE SET is_on=excluded.is_on,
         brightness_percent=excluded.brightness_percent,command_id=excluded.command_id,
         confirmed_at=NULL,updated_at=excluded.updated_at,expires_at=excluded.expires_at",
        params![light.node,input.on,brightness,command,time,time+app.config.timeout_secs*1000]
    )?;
    let message = json!({
        "type":"lighting.set","commandId":command,
        "payload":{"on":input.on,"brightnessPercent":brightness}
    });
    let sent = app.publish(&light.key, &message);
    if sent.is_ok() {
        Audit {plant:Some(plant_id),node:&light.node,command:Some(&command),rule:None}.record(
            db,"lighting","command.sent",
            json!({"on":input.on,"brightnessPercent":brightness,"source":if manual {"MANUAL"} else {"SCHEDULE"}})
        )?;
    } else {
        delivery_failed(db, &command)?;
    }
    app.emit("light.updated");
    sent?;
    Ok(light.node)
}

pub(super) fn complete(
    db: &Connection,
    key: &str,
    command: &str,
    success: bool,
    payload: &Value,
) -> Result<()> {
    let time = now();
    let state = db.query_row(
        "SELECT s.node_id,p.id,s.is_on,s.brightness_percent FROM lights s JOIN nodes n ON s.node_id=n.id
         LEFT JOIN plants p ON p.node_id=n.id WHERE n.node_key=? AND n.archived_at IS NULL
         AND s.command_id=? AND s.confirmed_at IS NULL AND s.expires_at>=?",
        params![key,command,time], |r| Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,
            r.get::<_,bool>(2)?,r.get::<_,f64>(3)?))
    ).optional()?;
    let Some((node, plant, on, brightness)) = state else {
        return Ok(());
    };
    if success
        && (payload["on"].as_bool() != Some(on)
            || payload["brightnessPercent"].as_f64() != Some(brightness))
    {
        return Err(conflict("INVALID_COMMAND_RESULT"));
    }
    let changed = db.execute(
        "UPDATE lights SET confirmed_at=?1,command_id=?2 WHERE node_id=?3 AND command_id=?4 AND confirmed_at IS NULL",
        params![success.then_some(time),success.then_some(command),node,command]
    )?;
    if changed == 1 {
        Audit {
            plant: plant.as_deref(),
            node: &node,
            command: Some(command),
            rule: None,
        }
        .record(
            db,
            "lighting",
            if success {
                "action.confirmed"
            } else {
                "action.failed"
            },
            json!({"success":success}),
        )?;
    }
    Ok(())
}

pub(super) fn tick(db: &Connection, app: &App, time: i64) -> Result<()> {
    let mut stmt = db.prepare(
        "SELECT s.plant_id,s.start_time,s.end_time,s.brightness_percent,s.timezone FROM schedules s
         JOIN plants p ON s.plant_id=p.id WHERE s.enabled=1 AND p.archived_at IS NULL AND p.node_id IS NOT NULL"
    )?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let plan = Schedule {
            enabled: true,
            start_time: r.get(1)?,
            end_time: r.get(2)?,
            brightness_percent: r.get(3)?,
            timezone: r.get(4)?,
        };
        // A legacy timezone may be unknown to this build. Skip only that plan.
        let Ok(on) = plan.is_on(time) else {
            continue;
        };
        let request = Light {
            on,
            brightness_percent: plan.brightness_percent,
        };
        // One unavailable node must not stop other plants' schedules.
        let _ = dispatch(db, app, &r.get::<_, String>(0)?, request, false);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_intervals_are_half_open_including_dst_and_midnight() {
        let mut plan = Schedule {
            enabled: true,
            start_time: "06:00".into(),
            end_time: "22:00".into(),
            brightness_percent: 80,
            timezone: "Europe/Berlin".into(),
        };
        let at = |s: &str| DateTime::parse_from_rfc3339(s).unwrap().timestamp_millis();
        assert!(plan.is_on(at("2026-10-01T04:00:00Z")).unwrap());
        assert!(!plan.is_on(at("2026-10-01T20:00:00Z")).unwrap());
        assert!(plan.is_on(at("2026-10-25T05:00:00Z")).unwrap());
        std::mem::swap(&mut plan.start_time, &mut plan.end_time);
        assert!(plan.is_on(at("2026-10-01T23:00:00Z")).unwrap());
        assert!(!plan.is_on(at("2026-10-01T12:00:00Z")).unwrap());
        plan.start_time = "06:00".into();
        assert!(plan.is_on(0).is_err());
        for invalid in ["7:00", "24:00", "12:60", "00:00:00", "ab:cd", "😄"] {
            assert!(minutes(invalid).is_err());
        }
    }
}
