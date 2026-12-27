#include "ui_menu.h"

#include <pebble.h>
#include <stdio.h>

#include "ui_confirm.h"
#include "ui_format.h"
#include "ui_settings.h"
#include "ui_summary.h"

enum {
  MENU_ROW_SUMMARY = 0,
  MENU_ROW_FINISH_SAVE = 1,
  MENU_ROW_DISCARD_RESET = 2,
  MENU_ROW_SETTINGS = 3,
  MENU_ROW_SYNC_STATUS = 4,
  MENU_ROW_COUNT = 5
};

static Window *s_window = NULL;
static MenuLayer *s_menu_layer = NULL;
static const AppContext *s_ctx = NULL;

/* Sync Status screen (pending count 0..10 + manual Sync Now hook for #5) */
static Window *s_sync_window = NULL;
static Layer *s_sync_canvas = NULL;
static char s_sync_feedback[32] = "";

static void sync_canvas_update_proc(Layer *layer, GContext *ctx) {
  GRect bounds = layer_get_bounds(layer);
  int16_t w = bounds.size.w;
  int16_t h = bounds.size.h;

  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, bounds, 0, GCornerNone);

  graphics_context_set_fill_color(ctx, GColorDarkGray);
  graphics_fill_rect(ctx, GRect(0, 0, w, 30), 0, GCornerNone);
  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, "SYNC STATUS", fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
                     GRect(4, 3, w - 8, 24),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  uint8_t pending = (s_ctx && s_ctx->get_pending_sync_count)
                        ? s_ctx->get_pending_sync_count()
                        : 0;
  bool connected = connection_service_peek_pebble_app_connection();

  char pending_buf[32];
  snprintf(pending_buf, sizeof(pending_buf), "Pending: %u / %u",
           (unsigned)pending, (unsigned)MAX_SYNC_QUEUE);
  GColor pending_color = GColorMintGreen;
  if (pending >= MAX_SYNC_QUEUE) {
    pending_color = GColorSunsetOrange;
  } else if (pending > 0) {
    pending_color = GColorYellow;
  }
  graphics_context_set_text_color(ctx, pending_color);
  graphics_draw_text(ctx, pending_buf, fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD),
                     GRect(8, 44, w - 16, 30),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  if (pending >= MAX_SYNC_QUEUE) {
    graphics_context_set_text_color(ctx, GColorSunsetOrange);
    graphics_draw_text(ctx, "Queue full - sync phone",
                       fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                       GRect(6, 76, w - 12, 20),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  }

  graphics_context_set_text_color(ctx, connected ? GColorMintGreen : GColorLightGray);
  graphics_draw_text(ctx, connected ? "Phone: Connected" : "Phone: Disconnected",
                     fonts_get_system_font(FONT_KEY_GOTHIC_18),
                     GRect(8, 100, w - 16, 26),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  if (s_sync_feedback[0] != '\0') {
    graphics_context_set_text_color(ctx, GColorCyan);
    graphics_draw_text(ctx, s_sync_feedback, fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                       GRect(8, 130, w - 16, 22),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  }

  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, "SEL: Sync Now", fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
                     GRect(8, h - 54, w - 16, 24),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  graphics_context_set_text_color(ctx, GColorLightGray);
  graphics_draw_text(ctx, "BACK: Return", fonts_get_system_font(FONT_KEY_GOTHIC_14),
                     GRect(8, h - 26, w - 16, 20),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
}

static void sync_select_handler(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  (void)context;
  uint8_t pending = (s_ctx && s_ctx->get_pending_sync_count)
                        ? s_ctx->get_pending_sync_count()
                        : 0;
  bool connected = connection_service_peek_pebble_app_connection();
  if (pending == 0) {
    snprintf(s_sync_feedback, sizeof(s_sync_feedback), "All matches synced");
  } else if (!connected) {
    snprintf(s_sync_feedback, sizeof(s_sync_feedback), "Phone disconnected");
  } else {
    snprintf(s_sync_feedback, sizeof(s_sync_feedback), "Syncing...");
  }
  if (s_ctx && s_ctx->on_sync_now) {
    s_ctx->on_sync_now();
  }
  if (s_sync_canvas) {
    layer_mark_dirty(s_sync_canvas);
  }
}

static void sync_click_config(void *context) {
  (void)context;
  window_single_click_subscribe(BUTTON_ID_SELECT, sync_select_handler);
}

static void sync_window_load(Window *window) {
  s_sync_feedback[0] = '\0';
  Layer *root = window_get_root_layer(window);
  s_sync_canvas = layer_create(layer_get_bounds(root));
  layer_set_update_proc(s_sync_canvas, sync_canvas_update_proc);
  layer_add_child(root, s_sync_canvas);
}

static void sync_window_unload(Window *window) {
  if (s_sync_canvas) {
    layer_destroy(s_sync_canvas);
    s_sync_canvas = NULL;
  }
  if (s_sync_window == window) {
    window_destroy(s_sync_window);
    s_sync_window = NULL;
  }
}

static void push_sync_status(void) {
  if (s_sync_window) {
    return;
  }
  s_sync_window = window_create();
  window_set_background_color(s_sync_window, GColorBlack);
  window_set_click_config_provider(s_sync_window, sync_click_config);
  window_set_window_handlers(s_sync_window, (WindowHandlers) {
    .load = sync_window_load,
    .unload = sync_window_unload
  });
  window_stack_push(s_sync_window, true);
}

static uint16_t get_num_sections(MenuLayer *menu_layer, void *data) {
  (void)menu_layer;
  (void)data;
  return 1;
}

static uint16_t get_num_rows(MenuLayer *menu_layer, uint16_t section_index, void *data) {
  (void)menu_layer;
  (void)section_index;
  (void)data;
  return MENU_ROW_COUNT;
}

static int16_t get_header_height(MenuLayer *menu_layer, uint16_t section_index, void *data) {
  (void)menu_layer;
  (void)section_index;
  (void)data;
  return MENU_CELL_BASIC_HEADER_HEIGHT;
}

static void draw_header(GContext *ctx, const Layer *cell_layer, uint16_t section_index, void *data) {
  (void)section_index;
  (void)data;
  menu_cell_basic_header_draw(ctx, cell_layer, "Match Menu");
}

static void draw_row(GContext *ctx, const Layer *cell_layer, MenuIndex *cell_index, void *data) {
  (void)data;
  if (!s_ctx) {
    return;
  }
  const ActiveMatchLog *log = s_ctx->match_log;
  const WatchSettings *cfg = s_ctx->settings;
  char subtitle[40];

  switch (cell_index->row) {
    case MENU_ROW_SUMMARY:
      snprintf(subtitle, sizeof(subtitle), "%u pts | Net %s%d",
               (unsigned)log->history_len,
               scoring_net_diff_team(s_ctx->match_state) > 0 ? "+" : "",
               (int)scoring_net_diff_team(s_ctx->match_state));
      menu_cell_basic_draw(ctx, cell_layer, "Match Summary", subtitle, NULL);
      break;
    case MENU_ROW_FINISH_SAVE: {
      uint8_t pending = s_ctx->get_pending_sync_count ? s_ctx->get_pending_sync_count() : 0;
      const char *sub = "Save & start new";
      if (log->history_len == 0) {
        sub = "No points yet";
      } else if (pending >= MAX_SYNC_QUEUE) {
        sub = "Queue full (10/10)";
      }
      menu_cell_basic_draw(ctx, cell_layer, "Finish & Save Match", sub, NULL);
      break;
    }
    case MENU_ROW_DISCARD_RESET:
      menu_cell_basic_draw(ctx, cell_layer, "Discard & Reset",
                           "Clear without saving", NULL);
      break;
    case MENU_ROW_SETTINGS:
      snprintf(subtitle, sizeof(subtitle), "%s | %s | %s",
               ui_format_match_format_short(cfg->default_format),
               ui_format_deuce_badge(cfg->default_deuce_rule),
               cfg->haptics_enabled ? "Haptics On" : "Haptics Off");
      menu_cell_basic_draw(ctx, cell_layer, "Settings", subtitle, NULL);
      break;
    case MENU_ROW_SYNC_STATUS: {
      uint8_t pending = s_ctx->get_pending_sync_count ? s_ctx->get_pending_sync_count() : 0;
      if (pending >= MAX_SYNC_QUEUE) {
        snprintf(subtitle, sizeof(subtitle), "%u / %u (FULL)",
                 (unsigned)pending, (unsigned)MAX_SYNC_QUEUE);
      } else {
        snprintf(subtitle, sizeof(subtitle), "%u pending", (unsigned)pending);
      }
      menu_cell_basic_draw(ctx, cell_layer, "Sync Status", subtitle, NULL);
      break;
    }
    default:
      break;
  }
}

static void select_callback(MenuLayer *menu_layer, MenuIndex *cell_index, void *data) {
  (void)menu_layer;
  (void)data;
  if (!s_ctx) {
    return;
  }
  APP_LOG(APP_LOG_LEVEL_INFO, "menu: selected row=%u", (unsigned)cell_index->row);

  switch (cell_index->row) {
    case MENU_ROW_SUMMARY:
      ui_summary_push(s_ctx, s_ctx->match_state->is_complete);
      break;
    case MENU_ROW_FINISH_SAVE:
      if (s_ctx->match_log->history_len == 0) {
        APP_LOG(APP_LOG_LEVEL_INFO, "menu: finish_and_save blocked (history_len=0)");
      } else if (s_ctx->on_finish_and_save) {
        s_ctx->on_finish_and_save();
      }
      break;
    case MENU_ROW_DISCARD_RESET:
      ui_confirm_discard_push(s_ctx);
      break;
    case MENU_ROW_SETTINGS:
      ui_settings_push(s_ctx);
      break;
    case MENU_ROW_SYNC_STATUS:
      push_sync_status();
      break;
    default:
      break;
  }
}

static void window_load(Window *window) {
  Layer *root = window_get_root_layer(window);
  s_menu_layer = menu_layer_create(layer_get_bounds(root));
  menu_layer_set_normal_colors(s_menu_layer, GColorBlack, GColorWhite);
  menu_layer_set_highlight_colors(s_menu_layer, GColorMintGreen, GColorBlack);
  menu_layer_set_callbacks(s_menu_layer, NULL, (MenuLayerCallbacks) {
    .get_num_sections = get_num_sections,
    .get_num_rows = get_num_rows,
    .get_header_height = get_header_height,
    .draw_header = draw_header,
    .draw_row = draw_row,
    .select_click = select_callback
  });
  menu_layer_set_click_config_onto_window(s_menu_layer, window);
  layer_add_child(root, menu_layer_get_layer(s_menu_layer));
}

static void window_appear(Window *window) {
  (void)window;
  if (s_menu_layer) {
    menu_layer_reload_data(s_menu_layer);
  }
}

static void window_unload(Window *window) {
  if (s_menu_layer) {
    menu_layer_destroy(s_menu_layer);
    s_menu_layer = NULL;
  }
  if (s_window == window) {
    window_destroy(s_window);
    s_window = NULL;
  }
}

void ui_menu_push(const AppContext *ctx) {
  if (s_window) {
    return;
  }
  s_ctx = ctx;
  s_window = window_create();
  window_set_background_color(s_window, GColorBlack);
  window_set_window_handlers(s_window, (WindowHandlers) {
    .load = window_load,
    .appear = window_appear,
    .unload = window_unload
  });
  APP_LOG(APP_LOG_LEVEL_INFO, "menu: pushed");
  window_stack_push(s_window, true);
}

void ui_menu_pop_if_open(void) {
  if (s_sync_window && window_stack_contains_window(s_sync_window)) {
    window_stack_remove(s_sync_window, true);
  }
  if (s_window && window_stack_contains_window(s_window)) {
    window_stack_remove(s_window, true);
  }
}

void ui_menu_notify_sync_updated(bool sync_in_flight, uint8_t pending_count) {
  if (s_sync_window) {
    if (sync_in_flight) {
      snprintf(s_sync_feedback, sizeof(s_sync_feedback), "Syncing...");
    } else if (pending_count == 0) {
      snprintf(s_sync_feedback, sizeof(s_sync_feedback), "All matches synced");
    } else if (!connection_service_peek_pebble_app_connection()) {
      snprintf(s_sync_feedback, sizeof(s_sync_feedback), "Phone disconnected");
    } else {
      snprintf(s_sync_feedback, sizeof(s_sync_feedback), "Sync retry needed");
    }
    if (s_sync_canvas) {
      layer_mark_dirty(s_sync_canvas);
    }
  }
  if (s_menu_layer) {
    menu_layer_reload_data(s_menu_layer);
  }
}

void ui_menu_notify_settings_updated(void) {
  if (s_menu_layer) {
    menu_layer_reload_data(s_menu_layer);
  }
}
