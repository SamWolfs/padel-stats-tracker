#include "ui_confirm.h"

#include <pebble.h>
#include <stdio.h>

typedef enum {
  CONFIRM_MODE_NONE = 0,
  CONFIRM_MODE_DISCARD,
  CONFIRM_MODE_QUEUE_FULL
} ConfirmMode;

static Window *s_window = NULL;
static Layer *s_canvas_layer = NULL;
static const AppContext *s_ctx = NULL;
static ConfirmMode s_mode = CONFIRM_MODE_NONE;
static void (*s_on_confirm_drop_oldest)(void) = NULL;

static void canvas_update_proc(Layer *layer, GContext *ctx) {
  if (!s_ctx) {
    return;
  }
  GRect bounds = layer_get_bounds(layer);
  int16_t w = bounds.size.w;
  int16_t h = bounds.size.h;

  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, bounds, 0, GCornerNone);

  if (s_mode == CONFIRM_MODE_QUEUE_FULL) {
    /* Alert header */
    int16_t header_h = 30;
    graphics_context_set_fill_color(ctx, GColorOrange);
    graphics_fill_rect(ctx, GRect(0, 0, w, header_h), 0, GCornerNone);
    graphics_context_set_text_color(ctx, GColorBlack);
    graphics_draw_text(ctx, "QUEUE FULL (10/10)", fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
                       GRect(4, 3, w - 8, header_h - 4),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

    /* Explicit warning line */
    graphics_context_set_text_color(ctx, GColorYellow);
    graphics_draw_text(ctx, "Queue full - sync phone",
                       fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
                       GRect(6, header_h + 6, w - 12, 44),
                       GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);

    /* Consequence explanation */
    graphics_context_set_text_color(ctx, GColorWhite);
    graphics_draw_text(ctx, "Drop oldest unsynced\nmatch to save this\nmatch?",
                       fonts_get_system_font(FONT_KEY_GOTHIC_18),
                       GRect(8, header_h + 54, w - 16, 68),
                       GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);

    /* Action buttons */
    int16_t btn_y = h - 66;
    graphics_context_set_fill_color(ctx, GColorSunsetOrange);
    graphics_fill_rect(ctx, GRect(10, btn_y, w - 20, 28), 4, GCornersAll);
    graphics_context_set_text_color(ctx, GColorBlack);
    graphics_draw_text(ctx, "SEL: Drop Oldest", fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
                       GRect(10, btn_y + 2, w - 20, 24),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

    graphics_context_set_text_color(ctx, GColorLightGray);
    graphics_draw_text(ctx, "BACK: Cancel", fonts_get_system_font(FONT_KEY_GOTHIC_18),
                       GRect(10, h - 30, w - 20, 24),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
    return;
  }

  /* CONFIRM_MODE_DISCARD */
  int16_t header_h = 34;
  graphics_context_set_fill_color(ctx, GColorSunsetOrange);
  graphics_fill_rect(ctx, GRect(0, 0, w, header_h), 0, GCornerNone);
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, "DISCARD MATCH?", fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD),
                     GRect(4, 2, w - 8, header_h - 2),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  char body[64];
  snprintf(body, sizeof(body), "Clear current match\n(%u pts) without\nsaving?",
           (unsigned)s_ctx->match_log->history_len);

  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, body, fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
                     GRect(10, header_h + 22, w - 20, 80),
                     GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);

  int16_t btn_y = h - 68;
  graphics_context_set_fill_color(ctx, GColorSunsetOrange);
  graphics_fill_rect(ctx, GRect(12, btn_y, w - 24, 28), 4, GCornersAll);
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, "SEL: Confirm Discard", fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
                     GRect(12, btn_y + 2, w - 24, 24),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  graphics_context_set_text_color(ctx, GColorLightGray);
  graphics_draw_text(ctx, "BACK: Cancel", fonts_get_system_font(FONT_KEY_GOTHIC_18),
                     GRect(12, h - 32, w - 24, 24),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
}

static void select_click_handler(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  (void)context;
  ConfirmMode mode = s_mode;
  const AppContext *ctx = s_ctx;
  void (*drop_cb)(void) = s_on_confirm_drop_oldest;

  if (mode == CONFIRM_MODE_DISCARD) {
    APP_LOG(APP_LOG_LEVEL_INFO, "confirm_discard: confirmed");
    ui_confirm_discard_pop_if_open();
    if (ctx && ctx->on_discard_and_reset) {
      ctx->on_discard_and_reset();
    }
  } else if (mode == CONFIRM_MODE_QUEUE_FULL) {
    APP_LOG(APP_LOG_LEVEL_INFO, "confirm_queue_full: confirmed drop oldest");
    ui_confirm_queue_full_pop_if_open();
    if (drop_cb) {
      drop_cb();
    }
  }
}

static void click_config_provider(void *context) {
  (void)context;
  window_single_click_subscribe(BUTTON_ID_SELECT, select_click_handler);
}

static void window_load(Window *window) {
  Layer *root = window_get_root_layer(window);
  s_canvas_layer = layer_create(layer_get_bounds(root));
  layer_set_update_proc(s_canvas_layer, canvas_update_proc);
  layer_add_child(root, s_canvas_layer);
}

static void window_unload(Window *window) {
  if (s_canvas_layer) {
    layer_destroy(s_canvas_layer);
    s_canvas_layer = NULL;
  }
  if (s_window == window) {
    window_destroy(s_window);
    s_window = NULL;
  }
  s_mode = CONFIRM_MODE_NONE;
  s_on_confirm_drop_oldest = NULL;
}

static void push_confirm_window(const AppContext *ctx, ConfirmMode mode,
                                void (*drop_cb)(void)) {
  if (s_window) {
    return;
  }
  s_ctx = ctx;
  s_mode = mode;
  s_on_confirm_drop_oldest = drop_cb;
  s_window = window_create();
  window_set_background_color(s_window, GColorBlack);
  window_set_click_config_provider(s_window, click_config_provider);
  window_set_window_handlers(s_window, (WindowHandlers) {
    .load = window_load,
    .unload = window_unload
  });
  window_stack_push(s_window, true);
}

void ui_confirm_discard_push(const AppContext *ctx) {
  APP_LOG(APP_LOG_LEVEL_INFO, "confirm_discard: pushed");
  push_confirm_window(ctx, CONFIRM_MODE_DISCARD, NULL);
}

void ui_confirm_discard_pop_if_open(void) {
  if (s_window && s_mode == CONFIRM_MODE_DISCARD && window_stack_contains_window(s_window)) {
    window_stack_remove(s_window, true);
  }
}

void ui_confirm_queue_full_push(const AppContext *ctx, void (*on_confirm_drop_oldest)(void)) {
  APP_LOG(APP_LOG_LEVEL_INFO, "confirm_queue_full: pushed (Queue full — sync phone)");
  push_confirm_window(ctx, CONFIRM_MODE_QUEUE_FULL, on_confirm_drop_oldest);
}

void ui_confirm_queue_full_pop_if_open(void) {
  if (s_window && s_mode == CONFIRM_MODE_QUEUE_FULL && window_stack_contains_window(s_window)) {
    window_stack_remove(s_window, true);
  }
}
