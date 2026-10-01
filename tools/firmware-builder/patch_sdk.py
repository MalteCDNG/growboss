"""ESP-IDF 5.5.1 already parses expiry but omits it from the public MQTT5 event.

Expose that parsed field so queued actuator commands expire at the broker's
remaining deadline. Fail the image build if the pinned SDK changes unexpectedly.
"""
import os
from pathlib import Path


def expose_expiry(idf: Path) -> None:
    mqtt = idf / "components" / "mqtt" / "esp-mqtt"
    changes = [
        (mqtt / "include" / "mqtt5_client.h", "} esp_mqtt5_event_property_t;",
         "    uint32_t message_expiry_interval; /*!< Remaining received message lifetime in seconds. */\n} esp_mqtt5_event_property_t;"),
        (mqtt / "mqtt5_client.c", "    client->event.property->subscribe_id = property.subscribe_id;",
         "    client->event.property->subscribe_id = property.subscribe_id;\n    client->event.property->message_expiry_interval = property.message_expiry_interval;"),
    ]
    for path, previous, replacement in changes:
        value = path.read_text()
        if replacement in value:
            continue
        if value.count(previous) != 1:
            raise RuntimeError("Unexpected ESP-IDF MQTT component; expiry patch refused.")
        path.write_text(value.replace(previous, replacement))


if __name__ == "__main__":
    expose_expiry(Path(os.environ.get("IDF_PATH", "/opt/esp/idf")))
