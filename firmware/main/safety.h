#pragma once
#include <stdbool.h>
#include <stdint.h>

#define GB_DAY_SECONDS 86400
#define GB_COOLDOWN_SECONDS 10800
#define GB_MAX_CYCLE_ML 250
#define GB_MAX_DAY_ML 1000
#define GB_MAX_PUMP_SECONDS 45
#define GB_BACKEND_LEASE_US 30000000LL
#define GB_RESERVATION_COUNT 32
#define GB_COMMAND_COUNT 64
#define GB_STATE_MAGIC 0x47420101

enum gb_error {
  GB_OK, GB_OFFLINE, GB_CLOCK_UNSYNCED, GB_TANK_EMPTY, GB_TANK_STALE,
  GB_LIMIT_EXCEEDED, GB_COOLDOWN, GB_STORAGE_FAILED, GB_PUMP_TIMEOUT,
  GB_BOOT_INTERRUPTED, GB_DISABLED, GB_COMMAND_EXPIRED
};
typedef struct {
  int64_t timestamp;
  uint32_t amount_ml;
} gb_reservation;
typedef struct {
  char id[37];
  uint32_t requested_ml;
  uint32_t actual_ml;
  uint8_t kind; // 1 irrigation, 2 lighting
  uint8_t status; // 1 reserved/in progress, 2 successful, 3 failed
  uint8_t error;
  uint8_t on;
  uint8_t brightness;
} gb_command_record;
typedef struct {
  uint32_t magic;
  uint32_t next_command;
  gb_reservation reservations[GB_RESERVATION_COUNT];
  gb_command_record commands[GB_COMMAND_COUNT];
} gb_persistent_state;
typedef struct {
  int64_t deadline_us;
  bool configured;
} gb_backend_lease;

float gb_percent(int raw, int zero_raw, int full_raw);
bool gb_uuid(const char *value);
void gb_backend_lease_start(gb_backend_lease *lease, int64_t monotonic_us);
void gb_backend_lease_renew(gb_backend_lease *lease, int64_t monotonic_us);
bool gb_backend_lease_active(const gb_backend_lease *lease, int64_t monotonic_us);
enum gb_error gb_backend_guard(const gb_backend_lease *lease, int64_t monotonic_us,
  int64_t wall_seconds, bool online, bool clock_adjusting);
enum gb_error gb_irrigation_guard(const gb_persistent_state *state, int64_t now,
  unsigned amount_ml, unsigned duration_seconds, bool online, bool pump_enabled,
  bool tank_enabled, bool tank_valid, float tank_percent);
int gb_reservation_slot(const gb_persistent_state *state, int64_t now);
int gb_find_command(const gb_persistent_state *state, const char *id);
const char *gb_error_name(enum gb_error error);
