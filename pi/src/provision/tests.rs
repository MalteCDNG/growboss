use super::*;
use crate::test_app;
use std::fs;

fn request() -> Input {
    Input::parse(json!({
        "board":"esp32","displayName":" Balkon ",
        "requestId":id(),
        "network":{"mode":"wifi","ssid":"privat","password":"nicht_ausgeben","mqttHost":"raspi.local"}
    })).unwrap()
}

#[test]
fn reservations_are_idempotent_and_exclude_secrets() {
    let app = test_app();
    let input = request();
    let reservation = {
        let mut db = app.db().unwrap();
        let r = reserve(&mut db, &input, None).unwrap();
        let (_, Json(payload)) = replay(&db, &input.request_id, None).unwrap().unwrap();
        assert_eq!(payload["node"]["id"], r.node);
        assert_eq!(payload["node"]["displayName"], "Balkon");
        assert_eq!(payload["node"]["status"], "UNKNOWN");
        assert_eq!(payload["build"]["id"], r.build);
        assert_eq!(payload["build"]["status"], "QUEUED");
        assert!(payload["build"]["downloadUrl"].is_null());
        assert!(!payload.to_string().contains("nicht_ausgeben"));
        assert_eq!(
            replay(&db, &input.request_id, Some(&r.node))
                .unwrap_err()
                .code,
            "REQUEST_ID_CONFLICT"
        );
        let rebuilt = reserve(&mut db, &request(), Some(&r.node)).unwrap();
        assert_eq!(rebuilt.key, r.key);
        assert_ne!(rebuilt.build, r.build);
        r
    };
    apply(&app, &reservation.build, "READY", FAILED).unwrap();
    // A delayed poll cannot overwrite a terminal result.
    apply(&app, &reservation.build, "FAILED", FAILED).unwrap();
    let db = app.db().unwrap();
    let value = project(&db, &reservation.build).unwrap();
    assert_eq!(value["status"], "READY");
    assert!(value["finishedAt"].is_string());
    assert_eq!(
        value["downloadUrl"],
        format!("/firmware-builds/{}/download", reservation.build)
    );
}

#[test]
fn removal_checks_assignment_commands_and_builds_before_revocation() {
    let dir = env::temp_dir().join(id());
    let app = test_app();
    let mut db = app.db().unwrap();
    let r = reserve(&mut db, &request(), None).unwrap();
    let secret = credentials::create(&dir, &r.key).unwrap();
    assert_eq!(
        archive(&mut db, &r.node, &dir).unwrap_err().code,
        "FIRMWARE_BUILD_PENDING"
    );
    db.execute("UPDATE builds SET status='READY'", []).unwrap();
    db.execute("INSERT INTO plants(id,name,species,profile_key,node_id) VALUES(?, 'P', 'Tomate', 'tomato', ?)",params![id(),r.node]).unwrap();
    assert_eq!(
        archive(&mut db, &r.node, &dir).unwrap_err().code,
        "NODE_ASSIGNED"
    );
    db.execute("UPDATE plants SET archived_at=?,node_id=NULL", [now()])
        .unwrap();
    db.execute("INSERT INTO lights(node_id,is_on,brightness_percent,command_id,updated_at,expires_at) VALUES(?,1,100,?,?,?)",
        params![r.node,id(),now(),now()+60000]).unwrap();
    assert_eq!(
        archive(&mut db, &r.node, &dir).unwrap_err().code,
        "COMMAND_PENDING"
    );
    assert_eq!(credentials::read(&dir, &r.key).unwrap(), secret);
    db.execute("UPDATE lights SET confirmed_at=?", [now()])
        .unwrap();
    archive(&mut db, &r.node, &dir).unwrap();
    archive(&mut db, &r.node, &dir).unwrap();
    assert!(credentials::read(&dir, &r.key).is_err());
    assert_eq!(
        project(&db, &r.build).unwrap_err().code,
        "FIRMWARE_BUILD_NOT_FOUND"
    );
    assert_eq!(node_key(&db, &r.node).unwrap_err().code, "NODE_NOT_FOUND");
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM audit WHERE event='node.archived'",
            [],
            |r| r.get::<_, usize>(0)
        )
        .unwrap(),
        1
    );
    fs::remove_dir(dir).unwrap();
}

#[tokio::test]
async fn stale_and_interrupted_requests_fail_without_resubmission() {
    let app = test_app();
    let (a, b) = {
        let mut db = app.db().unwrap();
        let a = reserve(&mut db, &request(), None).unwrap();
        let b = reserve(&mut db, &request(), None).unwrap();
        db.execute(
            "UPDATE builds SET status='BUILDING',created_at=0 WHERE id=?",
            [&a.build],
        )
        .unwrap();
        (a, b)
    };
    start(&app).unwrap();
    poll(&app).await.unwrap();
    let db = app.db().unwrap();
    for build in [a.build, b.build] {
        let state = project(&db, &build).unwrap();
        assert_eq!(state["status"], "FAILED");
        assert!(state["finishedAt"].is_string());
        assert!(state["downloadUrl"].is_null());
    }
}
