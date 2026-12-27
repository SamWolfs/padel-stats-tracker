#pragma once

#include "app_state.h"

void ui_confirm_discard_push(const AppContext *ctx);
void ui_confirm_discard_pop_if_open(void);

void ui_confirm_queue_full_push(const AppContext *ctx, void (*on_confirm_drop_oldest)(void));
void ui_confirm_queue_full_pop_if_open(void);
