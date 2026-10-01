#include <math.h>
#include <ctype.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/time.h>
#include <time.h>
#include "cJSON.h"
#include "driver/gpio.h"
#include "driver/gptimer.h"
#include "driver/ledc.h"
#include "esp_adc/adc_oneshot.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "mqtt_client.h"
#include "mqtt5_client.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "generated_config.h"
#include "safety.h"
#include "protocol.h"

#define TOPIC(kind) "growboss/nodes/" GB_NODE_KEY "/" kind
#define VERSION "growboss-espidf-1.0.1"
typedef struct {
  char id[37];
  uint32_t amount_ml;
  uint32_t duration_seconds;
  uint32_t generation;
  int64_t expires_us;
  uint8_t kind;
  bool on;
  uint8_t brightness;
} command;

static esp_mqtt_client_handle_t mqtt;
static adc_oneshot_unit_handle_t adc;
static adc_channel_t soil_channel, tank_channel;
static gptimer_handle_t pump_timer;
static nvs_handle_t safety_nvs;
static gb_persistent_state persistent;
static QueueHandle_t commands;
static atomic_bool online, pump_running, pump_timed_out;
static atomic_uint generation;
static bool storage_ready;
static bool light_on;
static unsigned light_brightness;
static gb_backend_lease backend_lease;
static bool clock_adjusting;
static portMUX_TYPE output_lock = portMUX_INITIALIZER_UNLOCKED;
static void set_light(bool on, unsigned brightness);

// Lease and clock-adjustment state are always checked under the actuator lock.
// Read wall time before taking the lock: libc time functions may acquire locks.
static enum gb_error control_guard_locked(time_t wall_seconds) {
  return gb_backend_guard(&backend_lease, esp_timer_get_time(), wall_seconds,
    atomic_load(&online), clock_adjusting);
}

static enum gb_error control_guard(void) {
  time_t wall_seconds = time(NULL);
  portENTER_CRITICAL(&output_lock);
  enum gb_error error = control_guard_locked(wall_seconds);
  portEXIT_CRITICAL(&output_lock);
  return error;
}

static void pump_off(void) {
  if (GB_PUMP_ENABLED) gpio_set_level(GB_PUMP_PIN, !GB_PUMP_ACTIVE_HIGH);
  atomic_store(&pump_running, false);
}

static bool IRAM_ATTR pump_alarm(gptimer_handle_t timer, const gptimer_alarm_event_data_t *event, void *context) {
  (void)timer; (void)event; (void)context;
  portENTER_CRITICAL_ISR(&output_lock);
  if (GB_PUMP_ENABLED) gpio_set_level(GB_PUMP_PIN, !GB_PUMP_ACTIVE_HIGH);
  atomic_store(&pump_timed_out, true);
  atomic_store(&pump_running, false);
  portEXIT_CRITICAL_ISR(&output_lock);
  return false;
}

static bool persist(void) {
  if (!storage_ready) return false;
  if (nvs_set_blob(safety_nvs, "state", &persistent, sizeof(persistent)) != ESP_OK ||
      nvs_commit(safety_nvs) != ESP_OK) {
    storage_ready = false;
    portENTER_CRITICAL(&output_lock);
    pump_off();
    set_light(false, 0);
    portEXIT_CRITICAL(&output_lock);
    return false;
  }
  return true;
}

static bool read_sensor(int pin, adc_channel_t channel, int zero, int full, float *value) {
  (void)pin;
  int total = 0;
  for (int index = 0; index < 8; index++) {
    int raw;
    if (adc_oneshot_read(adc, channel, &raw) != ESP_OK) return false;
    total += raw;
  }
  *value = gb_percent(total / 8, zero, full);
  return isfinite(*value);
}

static void publish_json(const char *topic, cJSON *message) {
  char *payload = cJSON_PrintUnformatted(message);
  if (payload && atomic_load(&online))
    esp_mqtt_client_enqueue(mqtt, topic, payload, 0, 1, 0, true);
  free(payload);
  cJSON_Delete(message);
}

static cJSON *status_json(bool connected) {
  cJSON *result = cJSON_CreateObject();
  cJSON_AddStringToObject(result, "nodeId", GB_NODE_KEY);
  cJSON_AddStringToObject(result, "firmwareVersion", VERSION);
  cJSON_AddNumberToObject(result, "uptimeSeconds", esp_timer_get_time() / 1000000);
  cJSON_AddStringToObject(result, "status", connected ? "ONLINE" : "OFFLINE");
  cJSON *capabilities = cJSON_AddArrayToObject(result, "capabilities");
  if (GB_SOIL_ENABLED) cJSON_AddItemToArray(capabilities, cJSON_CreateString("irrigation.moisture"));
  if (GB_TANK_ENABLED) cJSON_AddItemToArray(capabilities, cJSON_CreateString("irrigation.water_level"));
  if (GB_PUMP_ENABLED) cJSON_AddItemToArray(capabilities, cJSON_CreateString("irrigation.pump"));
  if (GB_LIGHT_ENABLED) cJSON_AddItemToArray(capabilities, cJSON_CreateString("lighting.light"));
  return result;
}

static void add_reading(cJSON *readings, const char *key, const char *measurement, float value) {
  cJSON *reading = cJSON_CreateObject();
  cJSON_AddStringToObject(reading, "deviceId", key);
  cJSON_AddStringToObject(reading, "measurement", measurement);
  cJSON_AddNumberToObject(reading, "value", roundf(value * 100) / 100);
  cJSON_AddStringToObject(reading, "unit", "percent");
  cJSON_AddItemToArray(readings, reading);
}

static void publish_telemetry(void) {
  time_t now = time(NULL);
  if (now < 1704067200 || (!GB_SOIL_ENABLED && !GB_TANK_ENABLED)) return;
  char timestamp[32];
  struct tm utc;
  gmtime_r(&now, &utc);
  strftime(timestamp, sizeof(timestamp), "%Y-%m-%dT%H:%M:%S.000Z", &utc);
  cJSON *result = cJSON_CreateObject();
  cJSON_AddStringToObject(result, "nodeId", GB_NODE_KEY);
  cJSON_AddStringToObject(result, "timestamp", timestamp);
  cJSON *readings = cJSON_AddArrayToObject(result, "readings");
  float percent;
  if (GB_SOIL_ENABLED && read_sensor(GB_SOIL_PIN, soil_channel, GB_SOIL_DRY_RAW, GB_SOIL_WET_RAW, &percent))
    add_reading(readings, "soil-01", "soil_moisture", percent);
  if (GB_TANK_ENABLED && read_sensor(GB_TANK_PIN, tank_channel, GB_TANK_EMPTY_RAW, GB_TANK_FULL_RAW, &percent))
    add_reading(readings, "tank-01", "water_level", percent);
  if (cJSON_GetArraySize(readings)) publish_json(TOPIC("telemetry"), result);
  else cJSON_Delete(result);
}

static void publish_result(const gb_command_record *record) {
  cJSON *result = cJSON_CreateObject();
  cJSON_AddStringToObject(result, "commandId", record->id);
  cJSON_AddStringToObject(result, "type", record->kind == 1 ? "irrigation.dispense.completed" : "lighting.set.completed");
  cJSON_AddBoolToObject(result, "success", record->status == 2);
  cJSON *payload = cJSON_AddObjectToObject(result, "payload");
  if (record->kind == 1) {
    cJSON_AddNumberToObject(payload, "requestedMl", record->requested_ml);
    cJSON_AddNumberToObject(payload, "actualMl", record->status == 2 ? record->actual_ml : 0);
  } else if (record->status == 2) {
    cJSON_AddBoolToObject(payload, "on", record->on);
    cJSON_AddNumberToObject(payload, "brightnessPercent", record->brightness);
  }
  if (record->status != 2) cJSON_AddStringToObject(payload, "errorMessage", gb_error_name(record->error));
  publish_json(TOPIC("events"), result);
}

static void set_light(bool on, unsigned brightness) {
  if (!GB_LIGHT_ENABLED) return;
  unsigned duty = on ? (brightness * 8191U / 100U) : 0;
  ledc_set_duty(LEDC_LOW_SPEED_MODE, LEDC_CHANNEL_0, duty);
  ledc_update_duty(LEDC_LOW_SPEED_MODE, LEDC_CHANNEL_0);
  light_on = on;
  light_brightness = on ? brightness : 0;
}

static void execute(const command *input) {
  int duplicate = gb_find_command(&persistent, input->id);
  if (duplicate >= 0) {
    // QoS duplicates replay a stored terminal response, never energize an actuator.
    publish_result(&persistent.commands[duplicate]);
    return;
  }
  unsigned slot = persistent.next_command++ % GB_COMMAND_COUNT;
  gb_command_record *record = &persistent.commands[slot];
  memset(record, 0, sizeof(*record));
  memcpy(record->id, input->id, sizeof(record->id));
  record->kind = input->kind;
  record->requested_ml = input->amount_ml;
  record->status = 3;
  enum gb_error error = GB_OK;
  if (!storage_ready) error = GB_STORAGE_FAILED;
  else if (!atomic_load(&online) || input->generation != atomic_load(&generation)) error = GB_OFFLINE;
  else if (esp_timer_get_time() >= input->expires_us) error = GB_COMMAND_EXPIRED;
  else error = control_guard();
  if (error == GB_OK && input->kind == 2) {
    if (!GB_LIGHT_ENABLED) error = GB_DISABLED;
    else {
      record->status = 1;
      if (!persist()) error = GB_STORAGE_FAILED;
      else {
        time_t wall_seconds = time(NULL);
        portENTER_CRITICAL(&output_lock);
        error = control_guard_locked(wall_seconds);
        if (error == GB_OK && input->generation != atomic_load(&generation)) error = GB_OFFLINE;
        if (error == GB_OK && esp_timer_get_time() >= input->expires_us) error = GB_COMMAND_EXPIRED;
        if (error == GB_OK) {
          set_light(input->on, input->brightness);
          record->status = 2;
          record->on = light_on;
          record->brightness = light_brightness;
        }
        portEXIT_CRITICAL(&output_lock);
      }
    }
  } else if (error == GB_OK) {
    float tank = 0;
    bool valid = GB_TANK_ENABLED && read_sensor(GB_TANK_PIN, tank_channel, GB_TANK_EMPTY_RAW, GB_TANK_FULL_RAW, &tank);
    time_t now = time(NULL);
    error = gb_irrigation_guard(&persistent, now, input->amount_ml, input->duration_seconds,
      atomic_load(&online), GB_PUMP_ENABLED, GB_TANK_ENABLED, valid, tank);
    if (error == GB_OK) {
      int reservation = gb_reservation_slot(&persistent, now);
      persistent.reservations[reservation] = (gb_reservation){ .timestamp = now + input->duration_seconds, .amount_ml = input->amount_ml };
      record->status = 1;
      if (!persist()) error = GB_STORAGE_FAILED;
      else {
        gptimer_set_raw_count(pump_timer, 0);
        gptimer_alarm_config_t alarm = { .alarm_count = input->duration_seconds * 1000000ULL };
        atomic_store(&pump_timed_out, false);
        if (gptimer_set_alarm_action(pump_timer, &alarm) != ESP_OK || gptimer_start(pump_timer) != ESP_OK)
          error = GB_STORAGE_FAILED;
        else {
          time_t wall_seconds = time(NULL);
          portENTER_CRITICAL(&output_lock);
          error = control_guard_locked(wall_seconds);
          if (error == GB_OK && input->generation != atomic_load(&generation)) error = GB_OFFLINE;
          if (error == GB_OK && atomic_load(&pump_timed_out)) error = GB_PUMP_TIMEOUT;
          if (error == GB_OK && esp_timer_get_time() >= input->expires_us) error = GB_COMMAND_EXPIRED;
          if (error == GB_OK) {
            atomic_store(&pump_running, true);
            gpio_set_level(GB_PUMP_PIN, GB_PUMP_ACTIVE_HIGH);
          }
          portEXIT_CRITICAL(&output_lock);
          const int64_t started = esp_timer_get_time();
          const double desired_seconds = input->amount_ml / (double)GB_PUMP_FLOW_ML_PER_SECOND;
          const int64_t desired_us = desired_seconds <= input->duration_seconds
            ? (int64_t)ceil(desired_seconds * 1000000)
            : input->duration_seconds * 1000000LL + 1;
          while (error == GB_OK && esp_timer_get_time() - started < desired_us) {
            error = control_guard();
            if (error != GB_OK) break;
            if (input->generation != atomic_load(&generation)) error = GB_OFFLINE;
            else if (atomic_load(&pump_timed_out) || !atomic_load(&pump_running)) error = GB_PUMP_TIMEOUT;
            else if (!read_sensor(GB_TANK_PIN, tank_channel, GB_TANK_EMPTY_RAW, GB_TANK_FULL_RAW, &tank)) error = GB_TANK_STALE;
            else if (tank <= 5) error = GB_TANK_EMPTY;
            if (error == GB_OK) vTaskDelay(pdMS_TO_TICKS(20));
          }
          pump_off();
          gptimer_stop(pump_timer);
          if (atomic_load(&pump_timed_out)) error = GB_PUMP_TIMEOUT;
          if (error == GB_OK) {
            record->status = 2;
            record->actual_ml = input->amount_ml;
          }
          // The full pre-run reservation remains counted even after a partial failure.
        }
      }
    }
  }
  if (error != GB_OK) { record->status = 3; record->error = error; }
  if (!persist()) { record->status = 3; record->error = GB_STORAGE_FAILED; }
  publish_result(record);
}

static void command_worker(void *context) {
  (void)context;
  command input;
  while (true) if (xQueueReceive(commands, &input, portMAX_DELAY) == pdTRUE) execute(&input);
}

static bool exact_fields(cJSON *value, const char *first, const char *second, const char *third) {
  if (!cJSON_IsObject(value)) return false;
  unsigned fields = 0;
  for (cJSON *item = value->child; item; item = item->next) {
    if (!item->string || (strcmp(item->string, first) && (!second || strcmp(item->string, second)) && (!third || strcmp(item->string, third)))) return false;
    fields++;
  }
  return fields == (third ? 3U : second ? 2U : 1U) && cJSON_GetObjectItemCaseSensitive(value, first) &&
    (!second || cJSON_GetObjectItemCaseSensitive(value, second)) && (!third || cJSON_GetObjectItemCaseSensitive(value, third));
}

static void receive_command(const char *data, size_t length, unsigned expiry_seconds) {
  gb_wire_command wire;
  if (!expiry_seconds || expiry_seconds > 120 || !gb_parse_command(data, length, &wire)) return;
  command input = {
    .generation = atomic_load(&generation),
    .expires_us = esp_timer_get_time() + expiry_seconds * 1000000LL,
    .kind = wire.kind, .amount_ml = wire.amount_ml, .duration_seconds = wire.duration_seconds,
    .on = wire.on, .brightness = wire.brightness,
  };
  memcpy(input.id, wire.id, sizeof(input.id));
  xQueueSend(commands, &input, 0);
}

static void synchronize_clock(cJSON *json) {
  if (!exact_fields(json, "timestamp", NULL, NULL)) return;
  cJSON *timestamp = cJSON_GetObjectItemCaseSensitive(json, "timestamp");
  if (!cJSON_IsString(timestamp) || strlen(timestamp->valuestring) != 24) return;
  const char *text = timestamp->valuestring;
  int year, month, day, hour, minute, second, millis;
  char tail;
  if (sscanf(text, "%4d-%2d-%2dT%2d:%2d:%2d.%3dZ%c", &year, &month, &day, &hour, &minute, &second, &millis, &tail) != 7 ||
      year < 2024 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59 || millis < 0 || millis > 999) return;
  struct tm parsed = { .tm_year = year - 1900, .tm_mon = month - 1, .tm_mday = day, .tm_hour = hour, .tm_min = minute, .tm_sec = second };
  const time_t now = mktime(&parsed); // TZ is explicitly UTC in app_main.
  struct tm verified;
  gmtime_r(&now, &verified);
  if (verified.tm_year != year - 1900 || verified.tm_mon != month - 1 || verified.tm_mday != day) return;
  unsigned config_generation;
  bool update_clock;
  portENTER_CRITICAL(&output_lock);
  if (!atomic_load(&online)) { portEXIT_CRITICAL(&output_lock); return; }
  config_generation = atomic_load(&generation);
  // A running pump still needs renewed authorization, without changing its clock.
  gb_backend_lease_renew(&backend_lease, esp_timer_get_time());
  update_clock = !atomic_load(&pump_running);
  if (update_clock) clock_adjusting = true;
  portEXIT_CRITICAL(&output_lock);
  if (update_clock) {
    // A backwards correction never frees future NVS reservations. The separate
    // clock-adjusting guard prevents either actuator starting during this call.
    struct timeval value = { .tv_sec = now, .tv_usec = millis * 1000 };
    int result = settimeofday(&value, NULL);
    portENTER_CRITICAL(&output_lock);
    if (result == 0 && atomic_load(&online) && config_generation == atomic_load(&generation))
      backend_lease.configured = true;
    clock_adjusting = false;
    portEXIT_CRITICAL(&output_lock);
  }
}

static void connection_lost_locked(void) {
  atomic_store(&online, false);
  atomic_fetch_add(&generation, 1);
  backend_lease.configured = false;
  backend_lease.deadline_us = 0;
  pump_off();
  set_light(false, 0);
}

static void connection_lost(void) {
  portENTER_CRITICAL(&output_lock);
  connection_lost_locked();
  portEXIT_CRITICAL(&output_lock);
}

static void mqtt_event(void *context, esp_event_base_t base, int32_t event_id, void *data) {
  (void)context; (void)base;
  esp_mqtt_event_handle_t event = data;
  if (event_id == MQTT_EVENT_CONNECTED) {
    portENTER_CRITICAL(&output_lock);
    gb_backend_lease_start(&backend_lease, esp_timer_get_time());
    atomic_store(&online, true);
    portEXIT_CRITICAL(&output_lock);
    esp_mqtt5_subscribe_property_config_t property = { .retain_as_published_flag = true, .retain_handle = 2 };
    esp_mqtt5_client_set_subscribe_property(mqtt, &property);
    esp_mqtt_client_subscribe(mqtt, TOPIC("commands"), 1);
    esp_mqtt5_client_set_subscribe_property(mqtt, &property);
    esp_mqtt_client_subscribe(mqtt, TOPIC("config"), 1);
    publish_json(TOPIC("status"), status_json(true));
  } else if (event_id == MQTT_EVENT_DISCONNECTED || event_id == MQTT_EVENT_ERROR) connection_lost();
  else if (event_id == MQTT_EVENT_DATA) {
    if (event->retain || event->qos != 1 || event->protocol_ver != MQTT_PROTOCOL_V_5 ||
        event->current_data_offset != 0 || event->total_data_len != event->data_len ||
        event->data_len <= 0 || event->data_len > 2048) return;
    if (event->topic_len == strlen(TOPIC("commands")) && !memcmp(event->topic, TOPIC("commands"), event->topic_len)) {
      receive_command(event->data, event->data_len, event->property ? event->property->message_expiry_interval : 0);
      return;
    }
    if (memchr(event->data, '\0', event->data_len)) return;
    for (int index = 0; index + 6 <= event->data_len; index++)
      if (!memcmp(event->data + index, "\\u0000", 6)) return;
    const char *end = NULL;
    cJSON *json = cJSON_ParseWithLengthOpts(event->data, event->data_len, &end, false);
    if (!json) return;
    while (end < event->data + event->data_len && isspace((unsigned char)*end)) end++;
    if (end != event->data + event->data_len) { cJSON_Delete(json); return; }
    if (event->topic_len == strlen(TOPIC("config")) && !memcmp(event->topic, TOPIC("config"), event->topic_len)) synchronize_clock(json);
    cJSON_Delete(json);
  }
}

static void wifi_event(void *context, esp_event_base_t base, int32_t event_id, void *data) {
  (void)context; (void)data;
  if (base == WIFI_EVENT && event_id == WIFI_EVENT_STA_START) esp_wifi_connect();
  else if (base == WIFI_EVENT && event_id == WIFI_EVENT_STA_DISCONNECTED) {
    connection_lost();
    esp_wifi_connect();
  }
}

static void sensor_init(int pin, adc_channel_t *channel) {
  adc_unit_t unit;
  ESP_ERROR_CHECK(adc_oneshot_io_to_channel(pin, &unit, channel));
  if (unit != ADC_UNIT_1) abort();
  adc_oneshot_chan_cfg_t config = { .atten = ADC_ATTEN_DB_12, .bitwidth = ADC_BITWIDTH_12 };
  ESP_ERROR_CHECK(adc_oneshot_config_channel(adc, *channel, &config));
}

void app_main(void) {
  // GPIO OFF is established before NVS, networking, parsing or any other task starts.
  if (GB_PUMP_ENABLED) {
    gpio_set_level(GB_PUMP_PIN, !GB_PUMP_ACTIVE_HIGH);
    gpio_config_t config = { .pin_bit_mask = 1ULL << GB_PUMP_PIN, .mode = GPIO_MODE_OUTPUT,
      .pull_up_en = !GB_PUMP_ACTIVE_HIGH, .pull_down_en = GB_PUMP_ACTIVE_HIGH };
    ESP_ERROR_CHECK(gpio_config(&config));
    pump_off();
    gptimer_config_t timer = { .clk_src = GPTIMER_CLK_SRC_DEFAULT, .direction = GPTIMER_COUNT_UP, .resolution_hz = 1000000 };
    ESP_ERROR_CHECK(gptimer_new_timer(&timer, &pump_timer));
    gptimer_event_callbacks_t callbacks = { .on_alarm = pump_alarm };
    ESP_ERROR_CHECK(gptimer_register_event_callbacks(pump_timer, &callbacks, NULL));
    ESP_ERROR_CHECK(gptimer_enable(pump_timer));
  }
  if (GB_LIGHT_ENABLED) {
    gpio_set_level(GB_LIGHT_PIN, !GB_LIGHT_ACTIVE_HIGH);
    gpio_set_direction(GB_LIGHT_PIN, GPIO_MODE_OUTPUT);
    ledc_timer_config_t timer = { .speed_mode = LEDC_LOW_SPEED_MODE, .duty_resolution = LEDC_TIMER_13_BIT,
      .timer_num = LEDC_TIMER_0, .freq_hz = 5000, .clk_cfg = LEDC_AUTO_CLK };
    ESP_ERROR_CHECK(ledc_timer_config(&timer));
    ledc_channel_config_t light = { .gpio_num = GB_LIGHT_PIN, .speed_mode = LEDC_LOW_SPEED_MODE,
      .channel = LEDC_CHANNEL_0, .timer_sel = LEDC_TIMER_0, .duty = 0,
      .flags.output_invert = !GB_LIGHT_ACTIVE_HIGH };
    ESP_ERROR_CHECK(ledc_channel_config(&light));
    set_light(false, 0);
  }
  setenv("TZ", "UTC0", 1); tzset();
  esp_log_level_set("*", ESP_LOG_NONE); // No credentials, SSIDs or broker addresses in firmware logs.
  ESP_ERROR_CHECK(nvs_flash_init()); // Never erase NVS automatically: reservations must survive errors.
  if (nvs_open("gb_safety", NVS_READWRITE, &safety_nvs) == ESP_OK) {
    size_t size = sizeof(persistent);
    esp_err_t result = nvs_get_blob(safety_nvs, "state", &persistent, &size);
    if (result == ESP_ERR_NVS_NOT_FOUND) {
      memset(&persistent, 0, sizeof(persistent));
      persistent.magic = GB_STATE_MAGIC;
      storage_ready = true;
      persist();
    } else storage_ready = result == ESP_OK && size == sizeof(persistent) && persistent.magic == GB_STATE_MAGIC;
    if (storage_ready) {
      for (unsigned index = 0; index < GB_COMMAND_COUNT; index++) if (persistent.commands[index].status == 1) {
        persistent.commands[index].status = 3;
        persistent.commands[index].error = GB_BOOT_INTERRUPTED;
        persistent.commands[index].actual_ml = 0;
      }
      persist();
    }
  }
  if (GB_SOIL_ENABLED || GB_TANK_ENABLED) {
    adc_oneshot_unit_init_cfg_t config = { .unit_id = ADC_UNIT_1 };
    ESP_ERROR_CHECK(adc_oneshot_new_unit(&config, &adc));
    if (GB_SOIL_ENABLED) sensor_init(GB_SOIL_PIN, &soil_channel);
    if (GB_TANK_ENABLED) sensor_init(GB_TANK_PIN, &tank_channel);
  }
  commands = xQueueCreate(8, sizeof(command));
  if (!commands) abort();
  if (xTaskCreate(command_worker, "actuators", 8192, NULL, 6, NULL) != pdPASS) abort();
  ESP_ERROR_CHECK(esp_netif_init());
  ESP_ERROR_CHECK(esp_event_loop_create_default());
  esp_netif_create_default_wifi_sta();
  wifi_init_config_t wifi_initial = WIFI_INIT_CONFIG_DEFAULT();
  ESP_ERROR_CHECK(esp_wifi_init(&wifi_initial));
  ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, wifi_event, NULL));
  wifi_config_t wifi = {0};
  memcpy(wifi.sta.ssid, GB_WIFI_SSID, strlen(GB_WIFI_SSID));
  memcpy(wifi.sta.password, GB_WIFI_PASSWORD, strlen(GB_WIFI_PASSWORD));
  wifi.sta.threshold.authmode = strlen(GB_WIFI_PASSWORD) ? WIFI_AUTH_WPA2_PSK : WIFI_AUTH_OPEN;
  ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));
  ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
  ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &wifi));
  ESP_ERROR_CHECK(esp_wifi_start());
  cJSON *offline = status_json(false);
  char *will = cJSON_PrintUnformatted(offline);
  cJSON_Delete(offline);
  if (!will) abort();
  esp_mqtt_client_config_t config = {
    .broker.address.hostname = GB_MQTT_HOST, .broker.address.port = GB_MQTT_PORT,
    .broker.address.transport = MQTT_TRANSPORT_OVER_TCP,
    .credentials.username = GB_MQTT_USERNAME, .credentials.client_id = GB_NODE_KEY,
    .credentials.authentication.password = GB_MQTT_PASSWORD,
    .session.protocol_ver = MQTT_PROTOCOL_V_5, .session.keepalive = 15,
    .session.last_will = { .topic = TOPIC("status"), .msg = will, .qos = 1, .retain = 1 },
    .network.reconnect_timeout_ms = 3000, .buffer.size = 4096,
  };
  mqtt = esp_mqtt_client_init(&config);
  free(will);
  if (!mqtt) abort();
  esp_mqtt5_connection_property_config_t connect = { .session_expiry_interval = 0, .maximum_packet_size = 4096, .receive_maximum = 8 };
  ESP_ERROR_CHECK(esp_mqtt5_client_set_connect_property(mqtt, &connect));
  ESP_ERROR_CHECK(esp_mqtt_client_register_event(mqtt, ESP_EVENT_ANY_ID, mqtt_event, NULL));
  ESP_ERROR_CHECK(esp_mqtt_client_start(mqtt));
  int64_t next_status_us = 0;
  bool reconnect_requested = false;
  while (true) {
    bool lease_expired = false;
    portENTER_CRITICAL(&output_lock);
    if (atomic_load(&online) && !gb_backend_lease_active(&backend_lease, esp_timer_get_time())) {
      // Expiry and OFF happen atomically with renewals and actuator activation.
      connection_lost_locked();
      lease_expired = true;
    }
    portEXIT_CRITICAL(&output_lock);
    if (lease_expired) {
      // IDF reconnect() only accepts WAIT_RECONNECT. Disconnect the old authenticated
      // transport first; its automatic reconnect also rechecks revoked credentials.
      esp_mqtt_client_disconnect(mqtt);
      reconnect_requested = true;
    }
    if (reconnect_requested && (atomic_load(&online) || esp_mqtt_client_reconnect(mqtt) == ESP_OK))
      reconnect_requested = false;
    int64_t monotonic_us = esp_timer_get_time();
    if (atomic_load(&online) && monotonic_us >= next_status_us) {
      publish_json(TOPIC("status"), status_json(true));
      publish_telemetry();
      next_status_us = monotonic_us + 10000000LL;
    }
    vTaskDelay(pdMS_TO_TICKS(100));
  }
}
