#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "app_state.h"

void ui_menu_push(const AppContext *ctx);
void ui_menu_pop_if_open(void);
void ui_menu_notify_sync_updated(bool sync_in_flight, uint8_t pending_count);
void ui_menu_notify_settings_updated(void);
