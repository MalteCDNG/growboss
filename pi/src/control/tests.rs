use super::*;
use crate::test_app;

// The MQTT transport is deliberately offline. Exercise the same transaction the
// manual and automatic send paths commit before a command leaves the process.
fn fixture() -> (App, i64) {
    let app = test_app();
    let time = now();
    {
        let db = app.db().unwrap();
        db.execute(
            "INSERT INTO nodes(id,node_key,display_name,status,last_seen_at,capabilities)
             VALUES('n','GB-01','Node','ONLINE',?,'[\"irrigation.pump\",\"lighting.light\"]')",
            [time],
        )
        .unwrap();
        db.execute_batch(
            "INSERT INTO plants(id,name,species,profile_key,node_id) VALUES('p','T','T','tomato','n');
             INSERT INTO devices(id,node_id,device_key,type,category,name,metadata)
                VALUES ('pump','n','pump-01','irrigation.pump','ACTUATOR','P','{\"calibrationMlPerSecond\":10}'),
                       ('tank','n','tank-01','irrigation.water_level','SENSOR','T','{}');"
        ).unwrap();
        db.execute(
            "INSERT INTO readings VALUES('r',?,'n','tank','water_level',80,'percent')",
            [time],
        )
        .unwrap();
    }
    (app, time)
}

fn reserve(db: &Connection, app: &App, amount: i64, time: i64) -> Result<Value> {
    irrigation::reserve(db, app, "p", amount, None, time)?;
    last_irrigation(db, "p")
}

fn audit_count(db: &Connection, kind: &str) -> i64 {
    db.query_row("SELECT count(*) FROM audit WHERE event=?", [kind], |r| {
        r.get(0)
    })
    .unwrap()
}

#[test]
fn unsafe_requests_never_reserve_water() {
    for (change, amount, code) in [
        ("UPDATE nodes SET status='OFFLINE'", 150, "NODE_OFFLINE"),
        ("UPDATE nodes SET status='DEGRADED'", 150, "NODE_OFFLINE"),
        (
            "UPDATE nodes SET last_seen_at=last_seen_at-45001",
            150,
            "NODE_OFFLINE",
        ),
        (
            "UPDATE nodes SET last_seen_at=last_seen_at+1",
            150,
            "NODE_OFFLINE",
        ),
        ("UPDATE plants SET node_id=NULL", 150, "NODE_NOT_ASSIGNED"),
        (
            "UPDATE nodes SET capabilities='[]'",
            150,
            "DEVICE_NOT_FOUND",
        ),
        (
            "DELETE FROM devices WHERE id='pump'",
            150,
            "DEVICE_NOT_FOUND",
        ),
        (
            "UPDATE devices SET enabled=0 WHERE id='pump'",
            150,
            "DEVICE_DISABLED",
        ),
        (
            "UPDATE devices SET enabled=0 WHERE id='tank'",
            150,
            "TANK_STATUS_UNKNOWN",
        ),
        ("DELETE FROM readings", 150, "TANK_STATUS_UNKNOWN"),
        (
            "UPDATE readings SET timestamp=timestamp-60001",
            150,
            "TANK_STATUS_UNKNOWN",
        ),
        (
            "UPDATE readings SET timestamp=timestamp+1",
            150,
            "TANK_STATUS_UNKNOWN",
        ),
        ("UPDATE readings SET value=5", 150, "TANK_EMPTY"),
        ("UPDATE readings SET value=0", 150, "TANK_EMPTY"),
        ("", 251, "IRRIGATION_LIMIT_EXCEEDED"),
        ("", 0, "IRRIGATION_LIMIT_EXCEEDED"),
        ("", -1, "IRRIGATION_LIMIT_EXCEEDED"),
        (
            "UPDATE devices SET metadata='{\"calibrationMlPerSecond\":1}'",
            150,
            "IRRIGATION_LIMIT_EXCEEDED",
        ),
    ] {
        let (app, time) = fixture();
        let db = app.db().unwrap();
        db.execute_batch(change).unwrap();
        assert_eq!(
            reserve(&db, &app, amount, time).unwrap_err().code,
            code,
            "{change} / {amount}"
        );
        assert!(last_irrigation(&db, "p").unwrap().is_null());
        assert_eq!(audit_count(&db, "action.planned"), 0);
    }
}

#[test]
fn pending_is_exclusive_and_timeout_keeps_budget_and_cooldown() {
    let (app, time) = fixture();
    let db = app.db().unwrap();
    let event = reserve(&db, &app, 150, time).unwrap();
    assert_eq!(event["maxDurationSeconds"], 18);
    assert_eq!(event["status"], "SENT");
    assert_eq!(
        reserve(&db, &app, 100, time).unwrap_err().code,
        "COMMAND_PENDING"
    );
    assert_eq!(archive(&db, "p").unwrap_err().code, "COMMAND_PENDING");
    assert!(!irrigation::expire(&db, time + 60_000).unwrap());
    assert!(irrigation::expire(&db, time + 60_001).unwrap());
    assert!(!irrigation::expire(&db, time + 60_002).unwrap());
    assert_eq!(audit_count(&db, "action.failed"), 1);
    let response = json!({"commandId":event["commandId"],"type":"irrigation.dispense.completed",
                        "success":true,"payload":{"requestedMl":150,"actualMl":148}});
    result(&db, "GB-01", &response).unwrap();
    assert_eq!(last_irrigation(&db, "p").unwrap()["status"], "TIMED_OUT");
    assert_eq!(
        reserve(&db, &app, 100, time).unwrap_err().code,
        "COOLDOWN_ACTIVE"
    );
    db.execute(
        "UPDATE profiles SET definition=json_set(definition,'$.irrigation.limits.maxPerDayMl',250)",
        [],
    )
    .unwrap();
    db.execute("UPDATE irrigation SET started_at=?", [time - 10_800_000])
        .unwrap();
    assert_eq!(
        reserve(&db, &app, 101, time).unwrap_err().code,
        "IRRIGATION_LIMIT_EXCEEDED"
    );
    reserve(&db, &app, 100, time).unwrap();
}

#[test]
fn topic_amount_replay_and_overdelivery_are_correlated() {
    for (actual, status) in [(148, "COMPLETED"), (900, "FAILED")] {
        let (app, time) = fixture();
        let db = app.db().unwrap();
        let event = reserve(&db, &app, 150, time).unwrap();
        let mut response = json!({"commandId":event["commandId"],"type":"irrigation.dispense.completed",
                            "success":true,"payload":{"requestedMl":149,"actualMl":actual}});
        assert_eq!(
            result(&db, "GB-01", &response).unwrap_err().code,
            "INVALID_COMMAND_RESULT"
        );
        response["payload"]["requestedMl"] = json!(150);
        result(&db, "GB-other", &response).unwrap();
        assert!(pending(&db, "n").unwrap());
        result(&db, "GB-01", &response).unwrap();
        response["payload"]["actualMl"] = json!(37);
        result(&db, "GB-01", &response).unwrap();
        let stored = last_irrigation(&db, "p").unwrap();
        assert_eq!(stored["status"], status);
        assert_eq!(stored["actualMl"].as_f64(), Some(actual as f64));
        assert_eq!(
            audit_count(&db, "action.confirmed") + audit_count(&db, "action.failed"),
            1
        );
        assert!(!pending(&db, "n").unwrap());
        if actual > 150 {
            db.execute("UPDATE irrigation SET started_at=?", [time - 86_400_000])
                .unwrap();
            assert_eq!(
                reserve(&db, &app, 101, time).unwrap_err().code,
                "IRRIGATION_LIMIT_EXCEEDED"
            );
            db.execute("UPDATE irrigation SET started_at=started_at-1", [])
                .unwrap();
            reserve(&db, &app, 101, time).unwrap();
        }
    }
}

#[test]
fn light_confirmation_checks_identity_expiry_and_reboot() {
    let (app, time) = fixture();
    let db = app.db().unwrap();
    db.execute(
        "INSERT INTO lights VALUES('n',1,73,'c',NULL,?,?)",
        [time + 60_000, time],
    )
    .unwrap();
    let mut response = json!({"commandId":"c","type":"lighting.set.completed","success":true,
        "payload":{"on":true,"brightnessPercent":71}});
    assert_eq!(
        result(&db, "GB-01", &response).unwrap_err().code,
        "INVALID_COMMAND_RESULT"
    );
    response["payload"]["brightnessPercent"] = json!(73);
    result(&db, "OTHER", &response).unwrap();
    assert!(pending(&db, "n").unwrap());
    db.execute("UPDATE lights SET expires_at=0", []).unwrap();
    result(&db, "GB-01", &response).unwrap();
    assert!(light_state(&db, "n").unwrap()["confirmedAt"].is_null());
    db.execute("UPDATE lights SET expires_at=?", [time + 60_000])
        .unwrap();
    result(&db, "GB-01", &response).unwrap();
    result(&db, "GB-01", &response).unwrap();
    assert_eq!(audit_count(&db, "action.confirmed"), 1);
    assert!(light_state(&db, "n").unwrap()["confirmedAt"].is_string());
    invalidate_light(&db, "n").unwrap();
    result(&db, "GB-01", &response).unwrap();
    assert!(light_state(&db, "n").unwrap()["confirmedAt"].is_null());
    assert!(!pending(&db, "n").unwrap());
}

#[tokio::test]
async fn rules_validate_before_activation_and_debounce_blocked_samples() {
    let (app, time) = fixture();
    let mut body = json!({"module":"irrigation","name":"Feuchte","cooldownSeconds":3600,
        "condition":{"measurement":"soil_moisture","operator":"lt","threshold":40},
        "action":{"type":"irrigation.dispense","amountMl":251}});
    let create = |body| rules::create(State(app.clone()), Path("p".into()), Json(body));
    assert_eq!(
        create(body.clone()).await.unwrap_err().code,
        "IRRIGATION_LIMIT_EXCEEDED"
    );
    body["action"]["amountMl"] = json!(100);
    let (_, Json(rule)) = create(body).await.unwrap();
    let key = rule["id"].as_str().unwrap();
    assert!(
        rules::update(
            State(app.clone()),
            Path(key.into()),
            Json(json!({"condition":{"threshold":41}}))
        )
        .await
        .is_err()
    );
    for (stamp, moisture) in [
        (time, 40.),
        (time - 60_001, 30.),
        (time + 60_000, 20.),
        (time, f64::NAN),
    ] {
        evaluate(&app, "n", stamp, moisture).unwrap();
    }
    assert_eq!(audit_count(&app.db().unwrap(), "action.failed"), 0);
    for _ in 0..3 {
        evaluate(&app, "n", time, 39.).unwrap();
    }
    let db = app.db().unwrap();
    assert_eq!(audit_count(&db, "action.failed"), 1);
    assert!(last_irrigation(&db, "p").unwrap().is_null());
    assert!(irrigation::reserve(&db, &app, "p", 100, Some(key), time).is_err());
    db.execute("UPDATE rules SET last_triggered_at=NULL", [])
        .unwrap();
    irrigation::reserve(&db, &app, "p", 100, Some(key), time).unwrap();
    let event = last_irrigation(&db, "p").unwrap();
    assert_eq!(event["source"], "AUTOMATION");
    assert_eq!(event["ruleId"], key);
    assert_eq!(audit_count(&db, "rule.triggered"), 1);
    irrigation::expire(&db, time + 60_001).unwrap();
    archive(&db, "p").unwrap();
    assert!(
        !db.query_row("SELECT enabled FROM rules WHERE id=?", [key], |r| r
            .get::<_, bool>(0))
            .unwrap()
    );
}

#[test]
fn missing_ack_fails_once_keeps_reservation_and_never_undoes_success() {
    let (app, time) = fixture();
    let db = app.db().unwrap();
    let event = reserve(&db, &app, 150, time).unwrap();
    let command = event["commandId"].as_str().unwrap();
    delivery_failed(&db, command).unwrap();
    delivery_failed(&db, command).unwrap();
    assert_eq!(audit_count(&db, "action.failed"), 1);
    let failed = last_irrigation(&db, "p").unwrap();
    assert_eq!(failed["status"], "FAILED");
    assert_eq!(failed["errorMessage"], "MQTT_PUBLISH_FAILED");
    assert_eq!(
        reserve(&db, &app, 100, time).unwrap_err().code,
        "COOLDOWN_ACTIVE"
    );
    db.execute("UPDATE irrigation SET started_at=?", [time - 10_800_000])
        .unwrap();
    let next = reserve(&db, &app, 100, time).unwrap();
    let next_command = next["commandId"].as_str().unwrap();
    irrigation::complete(
        &db,
        "GB-01",
        next_command,
        true,
        &json!({"actualMl":100,"requestedMl":100}),
    )
    .unwrap();
    delivery_failed(&db, next_command).unwrap();
    assert_eq!(last_irrigation(&db, "p").unwrap()["status"], "COMPLETED");
    let deadline = time + 60_000;
    db.execute(
        "INSERT INTO lights VALUES('n',1,73,'c',NULL,?,?)",
        [deadline, time],
    )
    .unwrap();
    delivery_failed(&db, "c").unwrap();
    delivery_failed(&db, "c").unwrap();
    assert_eq!(audit_count(&db, "action.failed"), 2);
    assert!(!pending(&db, "n").unwrap());
    assert_eq!(
        db.query_row("SELECT expires_at FROM lights WHERE node_id='n'", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        deadline
    );
}

#[test]
fn competing_requests_commit_only_one_reservation() {
    use std::{sync::Barrier, thread};

    let (app, time) = fixture();
    let barrier = Barrier::new(4);
    let attempt = || {
        barrier.wait();
        let db = app.db().unwrap();
        reserve(&db, &app, 150, time).map_err(|e| e.code)
    };
    thread::scope(|scope| {
        let handles = [
            scope.spawn(attempt),
            scope.spawn(attempt),
            scope.spawn(attempt),
            scope.spawn(attempt),
        ];
        let outcomes = handles.map(|h| h.join().unwrap());
        assert_eq!(outcomes.iter().filter(|r| r.is_ok()).count(), 1);
        assert!(
            outcomes
                .iter()
                .filter_map(|r| r.as_ref().err())
                .all(|code| *code == "COMMAND_PENDING")
        );
    });
    let db = app.db().unwrap();
    assert_eq!(audit_count(&db, "action.planned"), 1);
}
