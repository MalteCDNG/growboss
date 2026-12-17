//! Fresh MQTT 5 sessions. The broker ACK and the hardware result are distinct.
mod ingest;
use crate::{App, Error, Result, control};
pub use ingest::expire_presence;
use rumqttc::{
    Outgoing,
    v5::{
        AsyncClient, Event, Incoming, MqttOptions,
        mqttbytes::{
            QoS,
            v5::{Filter, PubAckReason, PublishProperties, SubscribeReasonCode},
        },
    },
};
use serde_json::Value;
use std::{
    sync::{Mutex, atomic::Ordering},
    time::{Duration, Instant},
};

const CAPACITY: usize = 16;
const DEADLINE: Duration = Duration::from_secs(5);

struct Pending {
    queued: Instant,
    packet: Option<u16>,
    command: Option<String>,
    light: bool,
}
impl Pending {
    fn fail(self, app: &App) {
        if let Some(command) = self.command {
            let result = app
                .db()
                .and_then(|db| control::delivery_failed(&db, &command));
            if let Err(e) = result {
                eprintln!("MQTT-Bestätigung: {e}")
            }
            app.emit(if self.light {
                "light.updated"
            } else {
                "irrigation.updated"
            });
        }
    }
}

struct Session {
    client: AsyncClient,
    pending: Vec<Pending>,
}
#[derive(Default)]
pub struct Broker(Mutex<Option<Session>>);

fn offline() -> Error {
    Error::new(503, "MQTT_PUBLISH_FAILED", "MQTT ist nicht bereit.")
}

impl Broker {
    pub fn connected(&self) -> bool {
        self.0.lock().is_ok_and(|s| s.is_some())
    }

    pub fn send(&self, key: &str, kind: &str, body: &Value) -> Result<()> {
        let mut state = self.0.lock().map_err(|_| offline())?;
        let session = state.as_mut().ok_or_else(offline)?;
        if session.pending.len() >= CAPACITY || !crate::valid_key(key) {
            return Err(offline());
        }
        let properties = PublishProperties {
            message_expiry_interval: Some(5),
            ..Default::default()
        };
        session
            .client
            .try_publish_with_properties(
                format!("growboss/nodes/{key}/{kind}"),
                QoS::AtLeastOnce,
                false,
                serde_json::to_vec(body)?,
                properties,
            )
            .map_err(|_| offline())?;
        session.pending.push(Pending {
            queued: Instant::now(),
            packet: None,
            command: body["commandId"].as_str().map(String::from),
            light: body["type"] == "lighting.set",
        });
        Ok(())
    }

    fn expired(&self) -> bool {
        self.0.lock().is_ok_and(|s| {
            s.as_ref()
                .and_then(|s| s.pending.first())
                .is_some_and(|p| p.queued.elapsed() >= DEADLINE)
        })
    }

    fn detach(&self, app: &App) {
        let retired = self.0.lock().ok().and_then(|mut slot| slot.take());
        if let Some(session) = retired {
            for item in session.pending {
                item.fail(app)
            }
            if let Ok(db) = app.db() {
                let _ = db.execute(
                    "UPDATE nodes SET status='OFFLINE' WHERE status IN ('ONLINE','DEGRADED')",
                    [],
                );
            }
            app.emit("node.status");
        }
    }
}

pub async fn run(app: App) {
    loop {
        // Never poll a disconnected event loop again. Its outgoing QoS store
        // could otherwise replay a physical action after a reconnect.
        let _ = session(&app).await;
        app.broker.detach(&app);
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

async fn session(app: &App) -> Result<()> {
    let c = &app.config;
    let mut options = MqttOptions::new(
        format!("growboss-pi-{}", std::process::id()),
        &c.mqtt_host,
        c.mqtt_port,
    );
    options
        .set_credentials(&c.username, &c.password)
        .set_clean_start(true)
        .set_session_expiry_interval(Some(0))
        .set_max_packet_size(Some(65536))
        .set_keep_alive(Duration::from_secs(15))
        .set_receive_maximum(Some(16))
        .set_outgoing_inflight_upper_limit(CAPACITY as u16)
        .set_connection_timeout(10);
    let (client, mut events) = AsyncClient::new(options, CAPACITY);
    let mut watchdog = tokio::time::interval(Duration::from_millis(250));
    loop {
        let next = events.poll();
        tokio::pin!(next);
        let event = loop {
            tokio::select! {
                biased;
                _=watchdog.tick()=>{if app.broker.expired(){return Err(offline())}},
                e=&mut next=>break e.map_err(|_|offline())?
            }
        };
        match event {
            Event::Incoming(Incoming::ConnAck(_)) => {
                let filters = ["status", "telemetry", "events"].map(|kind| {
                    let mut filter =
                        Filter::new(format!("growboss/nodes/+/{kind}"), QoS::AtLeastOnce);
                    filter.preserve_retain = true;
                    filter
                });
                client.try_subscribe_many(filters).map_err(|_| offline())?;
            }
            Event::Incoming(Incoming::SubAck(ack)) => {
                if ack.return_codes.len() != 3
                    || !ack
                        .return_codes
                        .iter()
                        .all(|v| matches!(v, SubscribeReasonCode::Success(_)))
                {
                    return Err(offline());
                }
                *app.broker.0.lock().map_err(|_| offline())? = Some(Session {
                    client: client.clone(),
                    pending: Vec::with_capacity(CAPACITY),
                });
            }
            Event::Incoming(Incoming::Publish(p)) => {
                app.metrics.received.fetch_add(1, Ordering::Relaxed);
                if ingest::handle(app, &p.topic, &p.payload, p.retain).is_err() {
                    app.metrics.rejected.fetch_add(1, Ordering::Relaxed);
                }
            }
            Event::Outgoing(Outgoing::Publish(pkid)) => {
                let mut slot = app.broker.0.lock().map_err(|_| offline())?;
                let pending = slot
                    .as_mut()
                    .and_then(|s| s.pending.iter_mut().find(|p| p.packet.is_none()))
                    .ok_or_else(offline)?;
                pending.packet = Some(pkid);
                app.metrics.sent.fetch_add(1, Ordering::Relaxed);
            }
            Event::Incoming(Incoming::PubAck(ack)) => {
                let pending = {
                    let mut slot = app.broker.0.lock().map_err(|_| offline())?;
                    let session = slot.as_mut().ok_or_else(offline)?;
                    let index = session
                        .pending
                        .iter()
                        .position(|p| p.packet == Some(ack.pkid))
                        .ok_or_else(offline)?;
                    session.pending.remove(index)
                };
                if ack.reason != PubAckReason::Success {
                    pending.fail(app)
                }
            }
            Event::Incoming(Incoming::Disconnect(_)) => return Err(offline()),
            _ => {}
        }
    }
}
