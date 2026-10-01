#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "protocol.h"

static bool parse(const char *value, gb_wire_command *command) {
  return gb_parse_command(value, strlen(value), command);
}

int main(void) {
  gb_wire_command command;
  const char *irrigation = "{\"commandId\":\"B805AA03-0E28-497A-903E-A2C07855B6FA\",\"type\":\"irrigation.dispense\",\"payload\":{\"amountMl\":100,\"maxDurationSeconds\":10}}";
  assert(parse(irrigation, &command));
  assert(command.kind == 1 && command.amount_ml == 100 && command.duration_seconds == 10);
  assert(strcmp(command.id, "b805aa03-0e28-497a-903e-a2c07855b6fa") == 0);
  assert(parse("{\"commandId\":\"b805aa03-0e28-497a-903e-a2c07855b6fa\",\"type\":\"lighting.set\",\"payload\":{\"on\":true,\"brightnessPercent\":80}}", &command));
  assert(command.kind == 2 && command.on && command.brightness == 80);
  const char *invalid[] = {
    "{}", "[]", "null", "bad json",
    "{\"commandId\":\"bad\",\"type\":\"irrigation.dispense\",\"payload\":{\"amountMl\":100,\"maxDurationSeconds\":10}}",
    "{\"commandId\":\"b805aa03-0e28-497a-903e-a2c07855b6fa\",\"type\":\"irrigation.dispense\",\"payload\":{\"amountMl\":1001,\"maxDurationSeconds\":10}}",
    "{\"commandId\":\"b805aa03-0e28-497a-903e-a2c07855b6fa\",\"type\":\"irrigation.dispense\",\"payload\":{\"amountMl\":0,\"maxDurationSeconds\":10}}",
    "{\"commandId\":\"b805aa03-0e28-497a-903e-a2c07855b6fa\",\"type\":\"irrigation.dispense\",\"payload\":{\"amountMl\":10.5,\"maxDurationSeconds\":10}}",
    "{\"commandId\":\"b805aa03-0e28-497a-903e-a2c07855b6fa\",\"type\":\"irrigation.dispense\",\"payload\":{\"amountMl\":100,\"maxDurationSeconds\":0}}",
    "{\"commandId\":\"b805aa03-0e28-497a-903e-a2c07855b6fa\",\"type\":\"irrigation.dispense\",\"payload\":{\"amountMl\":100,\"maxDurationSeconds\":121}}",
    "{\"commandId\":\"b805aa03-0e28-497a-903e-a2c07855b6fa\",\"type\":\"irrigation.dispense\",\"payload\":{\"amountMl\":100,\"amountMl\":20}}",
    "{\"commandId\":\"b805aa03-0e28-497a-903e-a2c07855b6fa\",\"type\":\"lighting.set\",\"payload\":{\"on\":1,\"brightnessPercent\":80}}",
    "{\"commandId\":\"b805aa03-0e28-497a-903e-a2c07855b6fa\",\"type\":\"lighting.set\",\"payload\":{\"on\":true,\"brightnessPercent\":101}}",
    "{\"commandId\":\"b805aa03-0e28-497a-903e-a2c07855b6fa\",\"type\":\"lighting.set\",\"payload\":{\"on\":true,\"brightnessPercent\":80,\"pin\":6}}",
    "{\"commandId\":\"b805aa03-0e28-497a-903e-a2c07855b6fa\",\"type\":\"lighting.set\\u0000ignored\",\"payload\":{\"on\":true,\"brightnessPercent\":80}}",
    "{\"commandId\":\"b805aa03-0e28-497a-903e-a2c07855b6fa\",\"type\":\"pump.start\",\"payload\":{\"on\":true,\"brightnessPercent\":80}}",
  };
  for (unsigned index = 0; index < sizeof(invalid) / sizeof(invalid[0]); index++) assert(!parse(invalid[index], &command));
  char trailing[300];
  snprintf(trailing, sizeof(trailing), "%s garbage", irrigation);
  assert(!parse(trailing, &command));
  assert(!gb_parse_command(irrigation, strlen(irrigation) + 1, &command));
  puts("Firmware strict command protocol tests passed.");
  return 0;
}
