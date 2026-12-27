#include "ui_settings.h"

#include <pebble.h>
#include <stdio.h>

#include "ui_format.h"

enum {
  SETTINGS_ROW_FORMAT = 0,
  SETTINGS_ROW_DEUCE = 1,
  SETTINGS_ROW_HAPTICS = 2,
  SETTINGS_ROW_COUNT = 3
};

static Window *s_window = NULL;
static MenuLayer *s_menu_layer = NULL;
static const AppContext *s_ctx = NULL;

static uint16_t get_num_sections(MenuLayer *menu_layer, void *data) {
  (void)menu_layer;
  (void)data;
  return 1;
}

static uint16_t get_num_rows(MenuLayer *menu_layer, uint16_t section_index, void *data) {
  (void)menu_layer;
  (void)section_index;
  (void)data;
  return SETTINGS_ROW_COUNT;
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
  const char *header = (s_ctx && s_ctx->match_log->history_len > 0)
                           ? "Settings (rules locked)"
                           : "Settings";
  menu_cell_basic_header_draw(ctx, cell_layer, header);
}

static void draw_row(GContext *ctx, const Layer *cell_layer, MenuIndex *cell_index, void *data) {
  (void)data;
  if (!s_ctx) {
    return;
  }
  const WatchSettings *cfg = s_ctx->settings;
  const ActiveMatchLog *log = s_ctx->match_log;
  bool locked = log->history_len > 0;
  char subtitle[40];

  switch (cell_index->row) {
    case SETTINGS_ROW_FORMAT:
      if (locked && cfg->default_format != log->format) {
        snprintf(subtitle, sizeof(subtitle), "%s (next)",
                 ui_format_match_format_label(cfg->default_format));
      } else {
        snprintf(subtitle, sizeof(subtitle), "%s",
                 ui_format_match_format_label(cfg->default_format));
      }
      menu_cell_basic_draw(ctx, cell_layer, "Match Format", subtitle, NULL);
      break;
    case SETTINGS_ROW_DEUCE:
      if (locked && cfg->default_deuce_rule != log->deuce_rule) {
        snprintf(subtitle, sizeof(subtitle), "%s (next)",
                 ui_format_deuce_rule_label(cfg->default_deuce_rule));
      } else {
        snprintf(subtitle, sizeof(subtitle), "%s",
                 ui_format_deuce_rule_label(cfg->default_deuce_rule));
      }
      menu_cell_basic_draw(ctx, cell_layer, "Deuce Rule", subtitle, NULL);
      break;
    case SETTINGS_ROW_HAPTICS:
      menu_cell_basic_draw(ctx, cell_layer, "Haptics",
                           cfg->haptics_enabled ? "On" : "Off", NULL);
      break;
    default:
      break;
  }
}

static void select_callback(MenuLayer *menu_layer, MenuIndex *cell_index, void *data) {
  (void)data;
  if (!s_ctx) {
    return;
  }
  WatchSettings *cfg = s_ctx->settings;

  switch (cell_index->row) {
    case SETTINGS_ROW_FORMAT:
      cfg->default_format = (MatchFormat)(((int)cfg->default_format + 1) % 3);
      break;
    case SETTINGS_ROW_DEUCE:
      cfg->default_deuce_rule = (cfg->default_deuce_rule == DEUCE_GOLDEN_POINT)
                                    ? DEUCE_ADVANTAGE
                                    : DEUCE_GOLDEN_POINT;
      break;
    case SETTINGS_ROW_HAPTICS:
      cfg->haptics_enabled = !cfg->haptics_enabled;
      break;
    default:
      return;
  }

  if (s_ctx->on_settings_changed) {
    s_ctx->on_settings_changed();
  }
  APP_LOG(APP_LOG_LEVEL_INFO,
          "settings updated default_fmt=%d active_fmt=%d default_deuce=%d active_deuce=%d haptics=%d",
          (int)cfg->default_format, (int)s_ctx->match_log->format,
          (int)cfg->default_deuce_rule, (int)s_ctx->match_log->deuce_rule,
          (int)cfg->haptics_enabled);
  menu_layer_reload_data(menu_layer);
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

void ui_settings_push(const AppContext *ctx) {
  if (s_window) {
    return;
  }
  s_ctx = ctx;
  s_window = window_create();
  window_set_background_color(s_window, GColorBlack);
  window_set_window_handlers(s_window, (WindowHandlers) {
    .load = window_load,
    .unload = window_unload
  });
  APP_LOG(APP_LOG_LEVEL_INFO, "settings: pushed");
  window_stack_push(s_window, true);
}

void ui_settings_notify_updated(void) {
  if (s_menu_layer) {
    menu_layer_reload_data(s_menu_layer);
  }
}

void ui_settings_pop_if_open(void) {
  if (s_window && window_stack_contains_window(s_window)) {
    window_stack_remove(s_window, true);
  }
}
