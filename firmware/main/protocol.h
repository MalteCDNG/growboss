#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct {
  char id[37];
  uint32_t amount_ml;
  uint32_t duration_seconds;
  uint8_t kind;
  bool on;
  uint8_t brightness;
} gb_wire_command;

bool gb_parse_command(const char *data, size_t length, gb_wire_command *command);
