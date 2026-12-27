#pragma once

#include "app_state.h"

void ui_settings_push(const AppContext *ctx);
void ui_settings_notify_updated(void);
void ui_settings_pop_if_open(void);
