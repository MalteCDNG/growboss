#include "protocol.h"
#include "safety.h"
#include "cJSON.h"
#include <ctype.h>
#include <math.h>
#include <string.h>

static bool exact(cJSON *value, const char *first, const char *second, const char *third) {
  if (!cJSON_IsObject(value)) return false;
  unsigned count = 0;
  for (cJSON *item = value->child; item; item = item->next) {
    if (!item->string || (strcmp(item->string, first) && strcmp(item->string, second) && (!third || strcmp(item->string, third)))) return false;
    count++;
  }
  return count == (third ? 3U : 2U) && cJSON_GetObjectItemCaseSensitive(value, first) &&
    cJSON_GetObjectItemCaseSensitive(value, second) && (!third || cJSON_GetObjectItemCaseSensitive(value, third));
}

static bool integer(cJSON *value, unsigned min, unsigned max) {
  return cJSON_IsNumber(value) && isfinite(value->valuedouble) && value->valuedouble >= min &&
    value->valuedouble <= max && floor(value->valuedouble) == value->valuedouble;
}

bool gb_parse_command(const char *data, size_t length, gb_wire_command *output) {
  if (!data || !output || !length || length > 2048 || memchr(data, '\0', length)) return false;
  for (size_t index = 0; index + 6 <= length; index++)
    if (!memcmp(data + index, "\\u0000", 6)) return false;
  const char *end = NULL;
  cJSON *json = cJSON_ParseWithLengthOpts(data, length, &end, false);
  if (!json) return false;
  while (end < data + length && isspace((unsigned char)*end)) end++;
  bool valid = end == data + length && exact(json, "commandId", "type", "payload");
  cJSON *id = cJSON_GetObjectItemCaseSensitive(json, "commandId");
  cJSON *type = cJSON_GetObjectItemCaseSensitive(json, "type");
  cJSON *payload = cJSON_GetObjectItemCaseSensitive(json, "payload");
  valid = valid && cJSON_IsString(id) && gb_uuid(id->valuestring) && cJSON_IsString(type);
  gb_wire_command command = {0};
  if (valid) {
    memcpy(command.id, id->valuestring, 37);
    for (unsigned index = 0; index < 36; index++) command.id[index] = tolower((unsigned char)command.id[index]);
    if (!strcmp(type->valuestring, "irrigation.dispense")) {
      cJSON *amount = cJSON_GetObjectItemCaseSensitive(payload, "amountMl");
      cJSON *duration = cJSON_GetObjectItemCaseSensitive(payload, "maxDurationSeconds");
      valid = exact(payload, "amountMl", "maxDurationSeconds", NULL) && integer(amount, 1, 1000) && integer(duration, 1, 120);
      if (valid) { command.kind = 1; command.amount_ml = amount->valueint; command.duration_seconds = duration->valueint; }
    } else if (!strcmp(type->valuestring, "lighting.set")) {
      cJSON *on = cJSON_GetObjectItemCaseSensitive(payload, "on");
      cJSON *brightness = cJSON_GetObjectItemCaseSensitive(payload, "brightnessPercent");
      valid = exact(payload, "on", "brightnessPercent", NULL) && cJSON_IsBool(on) && integer(brightness, 0, 100);
      if (valid) { command.kind = 2; command.on = cJSON_IsTrue(on); command.brightness = brightness->valueint; }
    } else valid = false;
  }
  if (valid) *output = command;
  cJSON_Delete(json);
  return valid;
}
