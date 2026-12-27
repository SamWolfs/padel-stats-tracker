#include "ui_summary.h"

#include <pebble.h>
#include <stdio.h>

#include "ui_format.h"
#include "ui_menu.h"

typedef struct {
  int16_t label_w;
  int16_t w_x;
  int16_t w_w;
  int16_t ue_x;
  int16_t ue_w;
  int16_t net_x;
  int16_t net_w;
} SummaryCols;

static SummaryCols compute_summary_cols(int16_t w) {
  SummaryCols cols;
  cols.label_w = (w * 39) / 100;
  cols.w_x = cols.label_w;
  cols.w_w = (w * 19) / 100;
  cols.ue_x = cols.w_x + cols.w_w;
  cols.ue_w = (w * 19) / 100;
  cols.net_x = cols.ue_x + cols.ue_w;
  cols.net_w = w - cols.net_x - 4;
  return cols;
}

static Window *s_window = NULL;
static Layer *s_canvas_layer = NULL;
static const AppContext *s_ctx = NULL;
static bool s_complete_mode = false;

static void draw_stat_row(GContext *ctx, int16_t y, int16_t w, int16_t row_h,
                          const SummaryCols *cols, const char *label,
                          uint16_t winners, uint16_t ues,
                          bool show_net, int16_t net_diff, bool highlight_row) {
  GFont font = fonts_get_system_font(highlight_row ? FONT_KEY_GOTHIC_18_BOLD : FONT_KEY_GOTHIC_18);
  GFont num_font = fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);

  if (highlight_row) {
    graphics_context_set_fill_color(ctx, GColorOxfordBlue);
    graphics_fill_rect(ctx, GRect(2, y, w - 4, row_h), 3, GCornersAll);
  }

  char w_buf[8];
  char ue_buf[8];
  char net_buf[8];
  snprintf(w_buf, sizeof(w_buf), "%u", (unsigned)winners);
  snprintf(ue_buf, sizeof(ue_buf), "%u", (unsigned)ues);
  if (show_net) {
    ui_format_net_diff(net_diff, net_buf, sizeof(net_buf));
  } else {
    snprintf(net_buf, sizeof(net_buf), "--");
  }

  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, label, font, GRect(6, y, cols->label_w - 6, row_h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

  graphics_context_set_text_color(ctx, GColorMintGreen);
  graphics_draw_text(ctx, w_buf, num_font, GRect(cols->w_x, y, cols->w_w, row_h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);

  graphics_context_set_text_color(ctx, GColorSunsetOrange);
  graphics_draw_text(ctx, ue_buf, num_font, GRect(cols->ue_x, y, cols->ue_w, row_h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);

  GColor net_color = GColorLightGray;
  if (show_net) {
    if (net_diff > 0) {
      net_color = GColorMintGreen;
    } else if (net_diff < 0) {
      net_color = GColorSunsetOrange;
    } else {
      net_color = GColorWhite;
    }
  }
  graphics_context_set_text_color(ctx, net_color);
  graphics_draw_text(ctx, net_buf, num_font, GRect(cols->net_x, y, cols->net_w, row_h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
}

static void canvas_update_proc(Layer *layer, GContext *ctx) {
  if (!s_ctx) {
    return;
  }
  GRect bounds = layer_get_bounds(layer);
  int16_t w = bounds.size.w;
  int16_t h = bounds.size.h;

  const ActiveMatchLog *log = s_ctx->match_log;
  const DerivedMatchState *st = s_ctx->match_state;

  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, bounds, 0, GCornerNone);

  /* Header banner */
  int16_t header_h = 28;
  GColor header_bg = GColorDarkGray;
  GColor header_fg = GColorWhite;
  const char *title = "MATCH SUMMARY";

  if (st->is_complete) {
    if (log->format == FORMAT_OPEN_ENDED) {
      header_bg = GColorYellow;
      header_fg = GColorBlack;
      title = "5 SETS DONE";
    } else if (st->our_team_won) {
      header_bg = GColorMintGreen;
      header_fg = GColorBlack;
      title = "MATCH WON";
    } else {
      header_bg = GColorSunsetOrange;
      header_fg = GColorBlack;
      title = "MATCH LOST";
    }
  }

  graphics_context_set_fill_color(ctx, header_bg);
  graphics_fill_rect(ctx, GRect(0, 0, w, header_h), 0, GCornerNone);
  graphics_context_set_text_color(ctx, header_fg);
  graphics_draw_text(ctx, title, fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
                     GRect(4, 2, w - 8, header_h - 2),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  /* Set scores + total points */
  char sets_buf[40];
  char pts_buf[20];
  ui_format_set_scores(st, sets_buf, sizeof(sets_buf));
  snprintf(pts_buf, sizeof(pts_buf), "%u pts", (unsigned)log->history_len);

  int16_t sets_y = header_h + 2;
  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, sets_buf, fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
                     GRect(6, sets_y, w - 64, 22),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

  graphics_context_set_text_color(ctx, GColorLightGray);
  graphics_draw_text(ctx, pts_buf, fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                     GRect(w - 58, sets_y + 4, 52, 18),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);

  int16_t div_y = sets_y + 24;
  graphics_context_set_stroke_color(ctx, GColorDarkGray);
  graphics_draw_line(ctx, GPoint(0, div_y), GPoint(w, div_y));

  /* Table headers */
  int16_t th_y = div_y + 2;
  SummaryCols cols = compute_summary_cols(w);

  GFont small_bold = fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD);
  graphics_context_set_text_color(ctx, GColorLightGray);
  graphics_draw_text(ctx, "Player", small_bold, GRect(6, th_y, cols.label_w - 6, 16),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  graphics_draw_text(ctx, "W", small_bold, GRect(cols.w_x, th_y, cols.w_w, 16),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
  graphics_draw_text(ctx, "UE", small_bold, GRect(cols.ue_x, th_y, cols.ue_w, 16),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
  graphics_draw_text(ctx, "Net", small_bold, GRect(cols.net_x, th_y, cols.net_w, 16),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);

  /* Stat rows */
  int16_t row_y = th_y + 18;
  int16_t row_h = 24;

  draw_stat_row(ctx, row_y, w, row_h, &cols, "Me",
                st->stats[OUTCOME_ME_WINNER], st->stats[OUTCOME_ME_UE],
                true, scoring_net_diff_me(st), false);

  draw_stat_row(ctx, row_y + row_h, w, row_h, &cols, "Partner",
                st->stats[OUTCOME_PARTNER_WINNER], st->stats[OUTCOME_PARTNER_UE],
                true, scoring_net_diff_partner(st), false);

  draw_stat_row(ctx, row_y + row_h * 2, w, row_h, &cols, "Opponents",
                st->stats[OUTCOME_OPP_WINNER], st->stats[OUTCOME_OPP_UE],
                false, 0, false);

  uint16_t team_w = (uint16_t)(st->stats[OUTCOME_ME_WINNER] + st->stats[OUTCOME_PARTNER_WINNER]);
  uint16_t team_ue = (uint16_t)(st->stats[OUTCOME_ME_UE] + st->stats[OUTCOME_PARTNER_UE]);
  draw_stat_row(ctx, row_y + row_h * 3 + 4, w, row_h + 2, &cols, "Our Team",
                team_w, team_ue, true, scoring_net_diff_team(st), true);

  /* Footer action bar */
  int16_t footer_h = 34;
  int16_t footer_y = h - footer_h;
  graphics_context_set_stroke_color(ctx, GColorDarkGray);
  graphics_draw_line(ctx, GPoint(0, footer_y), GPoint(w, footer_y));

  if (s_complete_mode || st->is_complete) {
    graphics_context_set_text_color(ctx, GColorYellow);
    graphics_draw_text(ctx, "SEL: Undo Match Pt", small_bold,
                       GRect(4, footer_y + 1, w - 8, 16),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
    graphics_context_set_text_color(ctx, GColorMintGreen);
    graphics_draw_text(ctx, "DN: Save & New Match", small_bold,
                       GRect(4, footer_y + 16, w - 8, 16),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  } else {
    graphics_context_set_text_color(ctx, GColorLightGray);
    graphics_draw_text(ctx, "BACK: Return", small_bold,
                       GRect(4, footer_y + 8, w - 8, 18),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  }
}

static void select_click_handler(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  (void)context;
  if (!s_ctx) {
    return;
  }
  if (s_complete_mode || s_ctx->match_state->is_complete) {
    APP_LOG(APP_LOG_LEVEL_INFO, "summary: SELECT undo match point");
    const AppContext *ctx = s_ctx;
    ui_summary_pop_if_open();
    ui_menu_pop_if_open();
    if (ctx->on_undo_match_point) {
      ctx->on_undo_match_point();
    }
  }
}

static void down_click_handler(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  (void)context;
  if (!s_ctx) {
    return;
  }
  if (s_complete_mode || s_ctx->match_state->is_complete) {
    APP_LOG(APP_LOG_LEVEL_INFO, "summary: DOWN save and new match");
    const AppContext *ctx = s_ctx;
    if (ctx->on_save_and_new_match) {
      ctx->on_save_and_new_match();
    }
  }
}

static void click_config_provider(void *context) {
  (void)context;
  window_single_click_subscribe(BUTTON_ID_SELECT, select_click_handler);
  window_single_click_subscribe(BUTTON_ID_DOWN, down_click_handler);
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
  s_complete_mode = false;
}

void ui_summary_push(const AppContext *ctx, bool match_complete_mode) {
  if (s_window) {
    s_ctx = ctx;
    s_complete_mode = match_complete_mode;
    if (s_canvas_layer) {
      layer_mark_dirty(s_canvas_layer);
    }
    return;
  }
  s_ctx = ctx;
  s_complete_mode = match_complete_mode;

  s_window = window_create();
  window_set_background_color(s_window, GColorBlack);
  window_set_click_config_provider(s_window, click_config_provider);
  window_set_window_handlers(s_window, (WindowHandlers) {
    .load = window_load,
    .unload = window_unload
  });
  APP_LOG(APP_LOG_LEVEL_INFO, "summary push complete_mode=%d", (int)match_complete_mode);
  window_stack_push(s_window, true);
}

void ui_summary_pop_if_open(void) {
  if (s_window && window_stack_contains_window(s_window)) {
    window_stack_remove(s_window, true);
  }
}
