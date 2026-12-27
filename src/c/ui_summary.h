#pragma once

#include <stdbool.h>

#include "app_state.h"

void ui_summary_push(const AppContext *ctx, bool match_complete_mode);
void ui_summary_pop_if_open(void);
