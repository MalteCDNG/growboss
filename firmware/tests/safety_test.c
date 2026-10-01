#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include "safety.h"

int main(void) {
  const int64_t now = 1790888400;
  gb_persistent_state state = { .magic = GB_STATE_MAGIC };
  assert(gb_percent(3000, 3000, 1000) == 0);
  assert(gb_percent(1000, 3000, 1000) == 100);
  assert(gb_percent(2000, 3000, 1000) == 50);
  assert(gb_percent(2000, 1000, 3000) == 50);
  assert(gb_percent(4000, 1000, 3000) == 100);
  assert(gb_percent(0, 1000, 3000) == 0);
  assert(isnan(gb_percent(1000, 1000, 1000)));
  assert(gb_uuid("b805aa03-0e28-497a-903e-a2c07855b6fa"));
  assert(!gb_uuid("../../bad"));
  assert(!gb_uuid("b805aa03-0e28-497a-903e-a2c07855b6fg"));
  gb_backend_lease lease = {0};
  assert(gb_backend_guard(&lease, 0, now, true, false) == GB_OFFLINE);
  gb_backend_lease_start(&lease, 1000);
  assert(gb_backend_guard(&lease, 1000, now, true, false) == GB_CLOCK_UNSYNCED);
  lease.configured = true;
  assert(gb_backend_guard(&lease, 1000, now, true, false) == GB_OK);
  assert(gb_backend_guard(&lease, 1000, now, false, false) == GB_OFFLINE);
  assert(gb_backend_guard(&lease, 1000, 0, true, false) == GB_CLOCK_UNSYNCED);
  assert(gb_backend_guard(&lease, 1000, now, true, true) == GB_CLOCK_UNSYNCED);
  assert(gb_backend_guard(&lease, 1000 + GB_BACKEND_LEASE_US - 1, now, true, false) == GB_OK);
  assert(gb_backend_guard(&lease, 1000 + GB_BACKEND_LEASE_US, now, true, false) == GB_OFFLINE);
  // Renewal depends only on monotonic time, even while the wall clock is unchanged.
  gb_backend_lease_renew(&lease, 1000 + GB_BACKEND_LEASE_US - 1);
  assert(gb_backend_guard(&lease, 1000 + GB_BACKEND_LEASE_US, now, true, false) == GB_OK);
  gb_backend_lease_start(&lease, 1000 + GB_BACKEND_LEASE_US);
  assert(gb_backend_guard(&lease, 1000 + GB_BACKEND_LEASE_US, now, true, false) == GB_CLOCK_UNSYNCED);
  assert(gb_irrigation_guard(&state, now, 100, 10, true, true, true, true, 80) == GB_OK);
  assert(gb_irrigation_guard(&state, now, 100, 10, false, true, true, true, 80) == GB_OFFLINE);
  assert(gb_irrigation_guard(&state, 0, 100, 10, true, true, true, true, 80) == GB_CLOCK_UNSYNCED);
  assert(gb_irrigation_guard(&state, now, 100, 10, true, false, true, true, 80) == GB_DISABLED);
  assert(gb_irrigation_guard(&state, now, 100, 10, true, true, false, false, 0) == GB_TANK_STALE);
  assert(gb_irrigation_guard(&state, now, 100, 10, true, true, true, false, 80) == GB_TANK_STALE);
  assert(gb_irrigation_guard(&state, now, 100, 10, true, true, true, true, 5) == GB_TANK_EMPTY);
  assert(gb_irrigation_guard(&state, now, 251, 10, true, true, true, true, 80) == GB_LIMIT_EXCEEDED);
  assert(gb_irrigation_guard(&state, now, 100, 46, true, true, true, true, 80) == GB_LIMIT_EXCEEDED);
  // Persisted uncertain reservations count exactly like successful cycles after reboot.
  for (unsigned index = 0; index < 4; index++)
    state.reservations[index] = (gb_reservation){ .timestamp = now - (index + 1) * GB_COOLDOWN_SECONDS, .amount_ml = 250 };
  assert(gb_irrigation_guard(&state, now, 1, 10, true, true, true, true, 80) == GB_LIMIT_EXCEEDED);
  state.reservations[0].timestamp = now - 1;
  assert(gb_irrigation_guard(&state, now, 100, 10, true, true, true, true, 80) == GB_COOLDOWN);
  state.reservations[0].timestamp = now + 3600;
  assert(gb_irrigation_guard(&state, now, 100, 10, true, true, true, true, 80) == GB_COOLDOWN);
  memset(state.reservations, 0, sizeof(state.reservations));
  state.reservations[0] = (gb_reservation){ .timestamp = now - GB_DAY_SECONDS, .amount_ml = 1000 };
  assert(gb_irrigation_guard(&state, now, 250, 45, true, true, true, true, 80) == GB_OK);
  strcpy(state.commands[4].id, "b805aa03-0e28-497a-903e-a2c07855b6fa");
  state.commands[4].status = 1;
  assert(gb_find_command(&state, state.commands[4].id) == 4);
  assert(gb_find_command(&state, "00000000-0000-4000-8000-000000000001") == -1);
  assert(strcmp(gb_error_name(GB_BOOT_INTERRUPTED), "BOOT_INTERRUPTED") == 0);
  puts("Firmware safety tests passed.");
  return 0;
}
