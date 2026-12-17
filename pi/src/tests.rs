use super::*;
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use rusqlite::params;
use tower::ServiceExt;

async fn api(app: &App, method: &str, path: &str, input: Value, expected: u16) -> Value {
    let request = Request::builder()
        .method(method)
        .uri(format!("/api{path}"))
        .header("content-type", "application/json")
        .body(Body::from(input.to_string()))
        .unwrap();
    let response = http::router(app.clone()).oneshot(request).await.unwrap();
    let status = response.status();
    assert_eq!(response.headers()["cache-control"], "no-store");
    let bytes = to_bytes(response.into_body(), 2_000_000).await.unwrap();
    assert_eq!(
        status.as_u16(),
        expected,
        "{} {path}: {}",
        method,
        String::from_utf8_lossy(&bytes)
    );
    if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap()
    }
}

#[tokio::test]
async fn onboarding_profiles_and_plant_archival() {
    let app = test_app();
    assert_eq!(
        api(&app, "GET", "/onboarding", Value::Null, 200).await["completed"],
        false
    );
    let time = api(&app, "POST", "/onboarding/complete", Value::Null, 200).await;
    assert_eq!(
        time,
        api(&app, "POST", "/onboarding/complete", Value::Null, 200).await
    );
    let mut profile: Value = serde_json::from_str(include_str!("tomato.json")).unwrap();
    profile["key"] = json!("herb");
    let mut invalid = profile.clone();
    invalid["irrigation"]["limits"]["maxPerDayMl"] = json!(100);
    api(&app, "POST", "/profiles", invalid, 400).await;
    api(&app, "POST", "/profiles", profile.clone(), 201).await;
    let plant = api(
        &app,
        "POST",
        "/plants",
        json!({"name":"Basilikum","species":"Ocimum","profileKey":"herb"}),
        201,
    )
    .await;
    assert_eq!(plant["latestReadings"], json!([]));
    let path = format!("/plants/{}", plant["id"].as_str().unwrap());
    assert_eq!(
        api(&app, "DELETE", "/profiles/herb", Value::Null, 409).await["error"]["code"],
        "PROFILE_IN_USE"
    );
    assert_eq!(
        api(&app, "DELETE", "/profiles/tomato", Value::Null, 409).await["error"]["code"],
        "PROFILE_PROTECTED"
    );
    api(&app, "DELETE", &path, Value::Null, 204).await;
    api(&app, "GET", &path, Value::Null, 404).await;
    api(&app, "DELETE", "/profiles/herb", Value::Null, 204).await;
    api(&app, "POST", "/profiles", profile, 409).await;
    let settings = api(&app, "GET", "/settings", Value::Null, 200).await;
    assert_eq!(settings["profiles"].as_array().unwrap().len(), 1);
    assert_eq!(settings["profiles"][0]["canDelete"], false);
}

#[tokio::test]
async fn charts_are_chronological_bounded_and_stable_across_chunks() {
    let app = test_app();
    let node = id();
    let p = id();
    let d = id();
    let path = format!("/plants/{p}/readings");
    {
        let db = app.db().unwrap();
        db.execute(
            "INSERT INTO nodes(id,node_key,display_name) VALUES(?,'n','N')",
            [&node],
        )
        .unwrap();
        db.execute(
            "INSERT INTO plants(id,name,species,profile_key,node_id) VALUES(?,'T','T','tomato',?)",
            params![p, node],
        )
        .unwrap();
        db.execute("INSERT INTO devices(id,node_id,device_key,type,category,name) VALUES(?,?,'tank','irrigation.water_level','SENSOR','Tank')",params![d,node]).unwrap();
    }
    assert_eq!(api(&app, "GET", &path, Value::Null, 200).await, json!([]));
    let base = now() - 1000;
    {
        let db = app.db().unwrap();
        for i in 0..100 {
            db.execute(
                "INSERT INTO readings VALUES(?,?,?,?,'water_level',?,'percent')",
                params![id(), base + i, node, d, i],
            )
            .unwrap();
        }
    }
    for n in [1, 31, 32, 33, 64, 99, 100] {
        let readings = api(
            &app,
            "GET",
            &format!("{path}?limit={n}&measurement=water_level"),
            Value::Null,
            200,
        )
        .await;
        assert_eq!(readings.as_array().unwrap().len(), n);
        for (i, sample) in readings.as_array().unwrap().iter().enumerate() {
            assert_eq!(sample["value"].as_f64(), Some((100 - n + i) as f64));
        }
    }
    for q in [
        "limit=2001",
        "limit=0",
        "from=bad",
        "measurement=other",
        "extra=1",
    ] {
        api(&app, "GET", &format!("{path}?{q}"), Value::Null, 400).await;
    }
    let plant = format!("/plants/{p}");
    assert_eq!(
        api(&app, "GET", &plant, Value::Null, 200).await["latestReadings"][0]["value"],
        99.0
    );
    api(
        &app,
        "PATCH",
        &format!("/devices/{d}"),
        json!({"enabled":false}),
        200,
    )
    .await;
    assert_eq!(
        api(&app, "GET", &plant, Value::Null, 200).await["latestReadings"],
        json!([])
    );
}

#[tokio::test]
async fn no_credentials_or_cross_origin_writes() {
    let app = test_app();
    let mut request = Request::builder()
        .method("POST")
        .uri("/api/onboarding/complete")
        .header("host", "pi.local:3000")
        .header("origin", "http://other.test")
        .body(Body::empty())
        .unwrap();
    let res = http::router(app.clone()).oneshot(request).await.unwrap();
    assert_eq!(res.status(), 403);
    request = Request::builder()
        .method("POST")
        .uri("/api/hotspot")
        .header("content-type", "application/json")
        .body(Body::from("{wrong secret"))
        .unwrap();
    let res = http::router(app.clone()).oneshot(request).await.unwrap();
    assert_eq!(res.status(), 400);
    let bytes = to_bytes(res.into_body(), 65536).await.unwrap();
    assert!(!String::from_utf8_lossy(&bytes).contains("secret"));
    api(&app, "GET", "/plants/invalid", Value::Null, 400).await;
    api(&app, "GET", "/not-an-endpoint", Value::Null, 404).await;
}

#[tokio::test]
async fn invalid_and_duplicate_assignments_do_not_change_the_original() {
    let app = test_app();
    let n = id();
    app.db()
        .unwrap()
        .execute(
            "INSERT INTO nodes(id,node_key,display_name) VALUES(?,'n','N')",
            [&n],
        )
        .unwrap();
    let fields = json!({"name":"Test","species":"Tomate","nodeId":n});
    let plant = api(&app, "POST", "/plants", fields.clone(), 201).await;
    api(&app, "POST", "/plants", fields, 409).await;
    let path = format!("/plants/{}", plant["id"].as_str().unwrap());
    api(&app, "PATCH", &path, json!({"nodeId":id()}), 404).await;
    api(&app, "PATCH", &path, json!({"name":null}), 400).await;
    assert_eq!(api(&app, "GET", &path, Value::Null, 200).await, plant);
    let unassigned = api(&app, "PATCH", &path, json!({"nodeId":null}), 200).await;
    assert!(unassigned["node"].is_null());
}
