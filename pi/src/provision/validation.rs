use crate::{Error, Result};
use serde::Deserialize;
use serde_json::{Value, json};
use std::net::Ipv4Addr;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Input {
    pub request_id: String,
    pub display_name: String,
    pub board: String,
    pub network: Network,
    #[serde(default)]
    pub hardware: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, tag = "mode", rename_all = "lowercase")]
pub(super) enum Network {
    Hotspot {},
    Wifi {
        ssid: String,
        #[serde(default)]
        password: String,
        #[serde(rename = "mqttHost")]
        mqtt_host: Option<String>,
        #[serde(rename = "mqttPort")]
        mqtt_port: Option<u16>,
    },
}

pub(super) fn uuid(text: &str) -> Result<()> {
    if text.len() != 36 || uuid::Uuid::try_parse(text).is_err() {
        return Err(Error::bad());
    }
    Ok(())
}

pub(super) fn check_wifi(ssid: &str, password: &str, open_allowed: bool) -> bool {
    (1..=32).contains(&ssid.len())
        && !ssid.contains('\0')
        // The NetworkManager agent refuses control characters in hotspot names.
        && (open_allowed || !ssid.bytes().any(|b| b.is_ascii_control()))
        && ((open_allowed && password.is_empty())
            || ((8..=63).contains(&password.len())
                && password.bytes().all(|c| (32..=126).contains(&c))))
}

pub(super) fn check_host(host: &str) -> Result<&str> {
    let host = host.trim().strip_suffix('.').unwrap_or(host.trim());
    if host.is_empty() {
        return Err(Error::new(
            400,
            "MQTT_HOST_REQUIRED",
            "Bitte die vom ESP32 erreichbare MQTT-Adresse angeben.",
        ));
    }
    let valid = if host.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        host.parse::<Ipv4Addr>().is_ok()
    } else {
        host.len() <= 253
            && host.split('.').all(|label| {
                (1..=63).contains(&label.len())
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            })
    };
    if !valid {
        return Err(Error::new(
            400,
            "INVALID_MQTT_HOST",
            "Die MQTT-Adresse muss ein Hostname oder eine IPv4-Adresse sein.",
        ));
    }
    Ok(host)
}

impl Input {
    pub fn parse(body: Value) -> Result<Self> {
        if body.get("hardware").is_some_and(Value::is_null)
            || ["mqttHost", "mqttPort"]
                .iter()
                .any(|k| body["network"].get(k).is_some_and(Value::is_null))
        {
            return Err(Error::bad());
        }
        let mut input: Self = serde_json::from_value(body)?;
        uuid(&input.request_id)?;
        input.request_id.make_ascii_lowercase();
        input.display_name = input.display_name.trim().to_owned();
        if !(1..=120).contains(&input.display_name.encode_utf16().count())
            || input.display_name.contains('\0')
        {
            return Err(Error::bad());
        }
        if let Network::Wifi {
            ssid,
            password,
            mqtt_host,
            mqtt_port,
        } = &input.network
        {
            if !check_wifi(ssid, password, true) || *mqtt_port == Some(0) {
                return Err(Error::bad());
            }
            if let Some(host) = mqtt_host {
                check_host(host)?;
            }
        }
        validate_hardware(&input.board, &mut input.hardware)?;
        Ok(input)
    }
}

fn validate_hardware(board: &str, hw: &mut Value) -> Result<()> {
    // Keep in sync with packages/contracts/src/hardware.ts and the independent ESP-IDF builder check.
    let (pins, sensors, outputs): ([u64; 4], &[u64], &[u64]) = match board {
        "esp32" => (
            [34, 35, 26, 27],
            &[32, 33, 34, 35, 36, 39],
            &[4, 13, 14, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33],
        ),
        "esp32c3" => ([0, 1, 6, 7], &[0, 1, 3, 4], &[4, 5, 6, 7, 10]),
        "esp32s3" => (
            [1, 2, 16, 17],
            &[1, 2, 4, 5, 6, 7, 8, 9, 10],
            &[
                4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 21, 38, 39, 40, 41, 42,
            ],
        ),
        _ => return Err(Error::bad()),
    };
    if hw.is_null() {
        *hw = json!({
            "soil":{"enabled":false,"pin":pins[0],"dryRaw":3000,"wetRaw":1000},
            "tank":{"enabled":false,"pin":pins[1],"emptyRaw":1000,"fullRaw":3000},
            "pump":{"enabled":false,"pin":pins[2],"activeHigh":true,"flowMlPerSecond":10},
            "light":{"enabled":false,"pin":pins[3],"activeHigh":true}
        });
    }
    if hw.as_object().map(|o| o.len()) != Some(4)
        || (hw["pump"]["enabled"] == true && hw["tank"]["enabled"] != true)
    {
        return Err(Error::bad());
    }
    let mut used = 0u64;
    for name in ["soil", "tank", "pump", "light"] {
        let v = &hw[name];
        let count = if name == "light" { 3 } else { 4 };
        if v.as_object().map(|o| o.len()) != Some(count) {
            return Err(Error::bad());
        }
        let enabled = v["enabled"].as_bool().ok_or_else(Error::bad)?;
        let pin = v["pin"]
            .as_u64()
            .filter(|x| *x <= 48)
            .ok_or_else(Error::bad)?;
        let allowed = if matches!(name, "soil" | "tank") {
            let (a, b) = if name == "soil" {
                ("dryRaw", "wetRaw")
            } else {
                ("emptyRaw", "fullRaw")
            };
            if v[a] == v[b]
                || ![a, b]
                    .iter()
                    .all(|k| v[k].as_u64().is_some_and(|x| x <= 4095))
            {
                return Err(Error::bad());
            }
            sensors
        } else {
            if !v["activeHigh"].is_boolean()
                || (name == "pump"
                    && !v["flowMlPerSecond"]
                        .as_f64()
                        .is_some_and(|x| x > 0. && x <= 100.))
            {
                return Err(Error::bad());
            }
            outputs
        };
        if enabled {
            if !allowed.contains(&pin) || used & (1 << pin) != 0 {
                return Err(Error::bad());
            }
            used |= 1 << pin;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn disabled_defaults_safe_pins_and_calibration() {
        for board in ["esp32", "esp32c3", "esp32s3"] {
            let mut hw = Value::Null;
            validate_hardware(board, &mut hw).unwrap();
            assert_eq!(hw["pump"]["enabled"], false);
            hw["pump"]["enabled"] = json!(true);
            assert!(validate_hardware(board, &mut hw).is_err());
            for n in ["tank", "soil", "light"] {
                hw[n]["enabled"] = json!(true);
            }
            validate_hardware(board, &mut hw).unwrap();
            let valid = hw.clone();
            for (name, k, v) in [
                ("soil", "pin", json!(48)),
                ("tank", "pin", hw["soil"]["pin"].clone()),
                ("pump", "flowMlPerSecond", json!(0)),
                ("soil", "dryRaw", json!(1000)),
                ("light", "extra", json!(false)),
                ("tank", "fullRaw", json!(4096)),
            ] {
                hw = valid.clone();
                hw[name][k] = v;
                assert!(validate_hardware(board, &mut hw).is_err());
            }
        }
    }
    #[test]
    fn strict_network_fields() {
        for host in ["192.168.50.1", "growboss-pi.local.", "rpi"] {
            check_host(host).unwrap();
        }
        for host in [
            "",
            "http://host",
            "-x.local",
            "a..b",
            "host:1883",
            "260.0.0.1",
        ] {
            assert!(check_host(host).is_err());
        }
        assert!(!check_wifi(&"ä".repeat(17), "12345678", false));
        assert!(check_wifi("open", "", true));
        assert!(!check_wifi("hotspot", "", false));
        assert!(!check_wifi("hotspot\n", "12345678", false));
        let mut body = json!({"requestId":crate::id(),"board":"esp32","displayName":"Node","network":{"mode":"hotspot"}});
        assert!(Input::parse(body.clone()).is_ok());
        body["network"]["mqttPort"] = json!(1883);
        assert!(Input::parse(body).is_err());
    }
}
