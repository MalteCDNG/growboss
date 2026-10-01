#include "safety.h"
#include <math.h>
#include <stddef.h>
#include <string.h>

float gb_percent(int raw, int zero_raw, int full_raw) {
  if (zero_raw == full_raw) return NAN;
  const float value = 100.0f * (raw - zero_raw) / (full_raw - zero_raw);
  return fminf(100, fmaxf(0, value));
}

bool gb_uuid(const char *value) {
  if (!value || strlen(value) != 36) return false;
  for (unsigned index = 0; index < 36; index++) {
    if (index == 8 || index == 13 || index == 18 || index == 23) {
      if (value[index] != '-') return false;
    } else if (!((value[index] >= '0' && value[index] <= '9') ||
                 (value[index] >= 'a' && value[index] <= 'f') ||
                 (value[index] >= 'A' && value[index] <= 'F'))) return false;
  }
  return true;
}

void gb_backend_lease_start(gb_backend_lease *lease, int64_t monotonic_us) {
  lease->deadline_us = monotonic_us + GB_BACKEND_LEASE_US;
  lease->configured = false;
}

void gb_backend_lease_renew(gb_backend_lease *lease, int64_t monotonic_us) {
  lease->deadline_us = monotonic_us + GB_BACKEND_LEASE_US;
}

bool gb_backend_lease_active(const gb_backend_lease *lease, int64_t monotonic_us) {
  return monotonic_us >= 0 && monotonic_us < lease->deadline_us;
}

enum gb_error gb_backend_guard(const gb_backend_lease *lease, int64_t monotonic_us,
  int64_t wall_seconds, bool online, bool clock_adjusting) {
  if (!online || !gb_backend_lease_active(lease, monotonic_us)) return GB_OFFLINE;
  if (!lease->configured || clock_adjusting || wall_seconds < 1704067200) return GB_CLOCK_UNSYNCED;
  return GB_OK;
}

int gb_reservation_slot(const gb_persistent_state *state, int64_t now) {
  for (unsigned index = 0; index < GB_RESERVATION_COUNT; index++)
    if (!state->reservations[index].amount_ml ||
        state->reservations[index].timestamp <= now - GB_DAY_SECONDS) return (int)index;
  return -1;
}

enum gb_error gb_irrigation_guard(const gb_persistent_state *state, int64_t now,
  unsigned amount_ml, unsigned duration_seconds, bool online, bool pump_enabled,
  bool tank_enabled, bool tank_valid, float tank_percent) {
  if (!online) return GB_OFFLINE;
  if (!pump_enabled) return GB_DISABLED;
  if (now < 1704067200) return GB_CLOCK_UNSYNCED;
  if (!tank_enabled || !tank_valid || !isfinite(tank_percent)) return GB_TANK_STALE;
  if (tank_percent <= 5) return GB_TANK_EMPTY;
  if (!amount_ml || amount_ml > GB_MAX_CYCLE_ML || !duration_seconds ||
      duration_seconds > GB_MAX_PUMP_SECONDS) return GB_LIMIT_EXCEEDED;
  uint32_t day_ml = 0;
  for (unsigned index = 0; index < GB_RESERVATION_COUNT; index++) {
    const gb_reservation *reservation = &state->reservations[index];
    if (reservation->amount_ml && reservation->timestamp > now - GB_DAY_SECONDS) {
      day_ml += reservation->amount_ml;
      // Future timestamps after clock corrections conservatively remain locked.
      if (now - reservation->timestamp < GB_COOLDOWN_SECONDS) return GB_COOLDOWN;
    }
  }
  if (day_ml + amount_ml > GB_MAX_DAY_ML || gb_reservation_slot(state, now) < 0)
    return GB_LIMIT_EXCEEDED;
  return GB_OK;
}

int gb_find_command(const gb_persistent_state *state, const char *id) {
  for (unsigned index = 0; index < GB_COMMAND_COUNT; index++)
    if (strcmp(state->commands[index].id, id) == 0) return (int)index;
  return -1;
}

const char *gb_error_name(enum gb_error error) {
  static const char *names[] = {"", "NODE_OFFLINE", "CLOCK_UNSYNCED", "TANK_EMPTY",
    "STALE_SENSOR_DATA", "IRRIGATION_LIMIT_EXCEEDED", "COOLDOWN_ACTIVE", "STORAGE_FAILED",
    "PUMP_TIMEOUT", "BOOT_INTERRUPTED", "ACTUATOR_DISABLED", "COMMAND_EXPIRED"};
  return (unsigned)error < sizeof(names) / sizeof(names[0]) ? names[error] : "NODE_ERROR";
}
