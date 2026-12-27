#include <pebble.h>
#include <stdio.h>
#include <string.h>

#include "haptics.h"
#include "input_guard.h"
#include "scoring.h"

#define MULTI_CLICK_TIMEOUT_MS 280U
#define LONG_CLICK_DELAY_MS 500U
#define HIGHLIGHT_DURATION_MS 1500U

typedef enum {
  GESTURE_UP_SINGLE = 0,
  GESTURE_UP_DOUBLE = 1,
  GESTURE_UP_LONG = 2,
  GESTURE_DOWN_SINGLE = 3,
  GESTURE_DOWN_DOUBLE = 4,
  GESTURE_DOWN_LONG = 5,
  GESTURE_COUNT = 6
} ButtonGesture;

static Window *s_main_window;
static Layer *s_canvas_layer;

static ActiveMatchLog s_match_log;
static DerivedMatchState s_match_state;
static InputGuard s_input_guard;
static bool s_haptics_enabled = true;

static PointOutcome s_button_map[GESTURE_COUNT] = {
  OUTCOME_ME_WINNER,
  OUTCOME_PARTNER_WINNER,
  OUTCOME_OPP_UE,
  OUTCOME_ME_UE,
  OUTCOME_PARTNER_UE,
  OUTCOME_OPP_WINNER
};

static PointOutcome s_highlighted_outcome = OUTCOME_COUNT;
static AppTimer *s_highlight_timer = NULL;
static AppTimer *s_cooldown_timer = NULL;
static bool s_show_back_hint = false;
static AppTimer *s_back_hint_timer = NULL;
static char s_last_action[24] = "Ready";

static const char *outcome_short_label(PointOutcome outcome) {
  switch (outcome) {
    case OUTCOME_ME_WINNER: return "Me W";
    case OUTCOME_PARTNER_WINNER: return "Ptr W";
    case OUTCOME_OPP_UE: return "Opp UE";
    case OUTCOME_ME_UE: return "Me UE";
    case OUTCOME_PARTNER_UE: return "Ptr UE";
    case OUTCOME_OPP_WINNER: return "Opp W";
    default: return "";
  }
}

static const char *point_label(uint8_t pts) {
  switch (pts) {
    case 0: return "0";
    case 1: return "15";
    case 2: return "30";
    case 3: return "40";
    default: return "AD";
  }
}

static void request_redraw(void) {
  if (s_canvas_layer) {
    layer_mark_dirty(s_canvas_layer);
  }
}

static void cancel_highlight_timer(void) {
  if (s_highlight_timer) {
    app_timer_cancel(s_highlight_timer);
    s_highlight_timer = NULL;
  }
}

static void cancel_cooldown_timer(void) {
  if (s_cooldown_timer) {
    app_timer_cancel(s_cooldown_timer);
    s_cooldown_timer = NULL;
  }
}

static void cancel_back_hint_timer(void) {
  if (s_back_hint_timer) {
    app_timer_cancel(s_back_hint_timer);
    s_back_hint_timer = NULL;
  }
}

static void highlight_timer_callback(void *context) {
  (void)context;
  s_highlight_timer = NULL;
  s_highlighted_outcome = OUTCOME_COUNT;
  request_redraw();
}

static void cooldown_timer_callback(void *context) {
  (void)context;
  s_cooldown_timer = NULL;
  input_guard_clear_point_cooldown(&s_input_guard);
}

static void back_hint_timer_callback(void *context) {
  (void)context;
  s_back_hint_timer = NULL;
  s_show_back_hint = false;
  input_guard_disarm_back(&s_input_guard);
  request_redraw();
}

static void handle_point_gesture(ButtonGesture gesture) {
  if (!input_guard_allow_point(&s_input_guard)) {
    APP_LOG(APP_LOG_LEVEL_INFO, "cooldown suppressed gesture=%d", (int)gesture);
    return;
  }

  PointOutcome outcome = s_button_map[gesture];
  PointMilestone milestone = MILESTONE_NONE;
  if (!scoring_record_point(&s_match_log, &s_match_state, outcome, &milestone)) {
    APP_LOG(APP_LOG_LEVEL_INFO, "point rejected complete=%d len=%u",
            (int)s_match_state.is_complete, (unsigned)s_match_log.history_len);
    return;
  }

  input_guard_start_point_cooldown(&s_input_guard);
  cancel_cooldown_timer();
  s_cooldown_timer = app_timer_register(POINT_COOLDOWN_MS, cooldown_timer_callback, NULL);

  haptics_play_outcome(outcome, milestone, s_haptics_enabled);

  s_highlighted_outcome = outcome;
  cancel_highlight_timer();
  s_highlight_timer = app_timer_register(HIGHLIGHT_DURATION_MS, highlight_timer_callback, NULL);

  if (milestone == MILESTONE_MATCH_WON) {
    snprintf(s_last_action, sizeof(s_last_action), "%s",
             s_match_state.our_team_won ? "Match Won!" : "Match Lost");
  } else if (milestone == MILESTONE_SET_WON) {
    snprintf(s_last_action, sizeof(s_last_action), "Set! %s", outcome_short_label(outcome));
  } else {
    snprintf(s_last_action, sizeof(s_last_action), "Last: %s", outcome_short_label(outcome));
  }

  APP_LOG(APP_LOG_LEVEL_INFO,
          "point outcome=%s len=%u set=%u games=%u-%u pts=%u-%u tb=%d complete=%d",
          outcome_short_label(outcome),
          (unsigned)s_match_log.history_len,
          (unsigned)s_match_state.current_set,
          (unsigned)s_match_state.sets[s_match_state.current_set].my_games,
          (unsigned)s_match_state.sets[s_match_state.current_set].opp_games,
          (unsigned)s_match_state.my_points,
          (unsigned)s_match_state.opp_points,
          (int)s_match_state.is_tiebreak,
          (int)s_match_state.is_complete);

  request_redraw();
}

static void up_multi_click_handler(ClickRecognizerRef recognizer, void *context) {
  (void)context;
  uint8_t clicks = click_number_of_clicks_counted(recognizer);
  handle_point_gesture(clicks >= 2 ? GESTURE_UP_DOUBLE : GESTURE_UP_SINGLE);
}

static void up_long_click_handler(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  (void)context;
  handle_point_gesture(GESTURE_UP_LONG);
}

static void down_multi_click_handler(ClickRecognizerRef recognizer, void *context) {
  (void)context;
  uint8_t clicks = click_number_of_clicks_counted(recognizer);
  handle_point_gesture(clicks >= 2 ? GESTURE_DOWN_DOUBLE : GESTURE_DOWN_SINGLE);
}

static void down_long_click_handler(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  (void)context;
  handle_point_gesture(GESTURE_DOWN_LONG);
}

static void select_single_click_handler(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  (void)context;
  if (!scoring_undo_point(&s_match_log, &s_match_state)) {
    /* Silent no-op at zero points */
    return;
  }

  cancel_cooldown_timer();
  input_guard_clear_point_cooldown(&s_input_guard);
  cancel_highlight_timer();
  s_highlighted_outcome = OUTCOME_COUNT;
  haptics_play_undo(s_haptics_enabled);

  if (s_match_log.history_len == 0) {
    snprintf(s_last_action, sizeof(s_last_action), "Ready");
  } else {
    snprintf(s_last_action, sizeof(s_last_action), "Last: Undo");
  }

  APP_LOG(APP_LOG_LEVEL_INFO,
          "undo len=%u set=%u games=%u-%u pts=%u-%u tb=%d complete=%d",
          (unsigned)s_match_log.history_len,
          (unsigned)s_match_state.current_set,
          (unsigned)s_match_state.sets[s_match_state.current_set].my_games,
          (unsigned)s_match_state.sets[s_match_state.current_set].opp_games,
          (unsigned)s_match_state.my_points,
          (unsigned)s_match_state.opp_points,
          (int)s_match_state.is_tiebreak,
          (int)s_match_state.is_complete);

  request_redraw();
}

static void back_single_click_handler(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  (void)context;
  BackPressAction action = input_guard_on_back_press(&s_input_guard);
  if (action == BACK_ACTION_EXIT) {
    APP_LOG(APP_LOG_LEVEL_INFO, "back double-press: exiting app");
    cancel_highlight_timer();
    cancel_cooldown_timer();
    cancel_back_hint_timer();
    window_stack_pop_all(true);
    return;
  }

  APP_LOG(APP_LOG_LEVEL_INFO, "back single-press: showing exit hint");
  s_show_back_hint = true;
  cancel_back_hint_timer();
  s_back_hint_timer = app_timer_register(BACK_EXIT_WINDOW_MS, back_hint_timer_callback, NULL);
  request_redraw();
}

static void click_config_provider(void *context) {
  (void)context;
  window_multi_click_subscribe(BUTTON_ID_UP, 1, 2, MULTI_CLICK_TIMEOUT_MS, true,
                               up_multi_click_handler);
  window_long_click_subscribe(BUTTON_ID_UP, LONG_CLICK_DELAY_MS, up_long_click_handler, NULL);

  window_multi_click_subscribe(BUTTON_ID_DOWN, 1, 2, MULTI_CLICK_TIMEOUT_MS, true,
                               down_multi_click_handler);
  window_long_click_subscribe(BUTTON_ID_DOWN, LONG_CLICK_DELAY_MS, down_long_click_handler, NULL);

  window_single_click_subscribe(BUTTON_ID_SELECT, select_single_click_handler);
  window_single_click_subscribe(BUTTON_ID_BACK, back_single_click_handler);
}

static void format_set_scores(char *buf, size_t buf_size) {
  buf[0] = '\0';
  size_t pos = 0;
  uint8_t last_set = s_match_state.current_set;
  for (uint8_t i = 0; i <= last_set && i < MAX_SETS; i++) {
    int written = snprintf(buf + pos, buf_size - pos, "%s%u-%u",
                           i > 0 ? "  " : "",
                           (unsigned)s_match_state.sets[i].my_games,
                           (unsigned)s_match_state.sets[i].opp_games);
    if (written <= 0 || (size_t)written >= buf_size - pos) {
      break;
    }
    pos += (size_t)written;
  }
}

static void draw_stat_cell(GContext *ctx, GRect cell, const char *label, uint16_t count,
                           GColor accent, bool highlighted) {
  GFont label_font = fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);
  GFont count_font = fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);

  if (highlighted) {
    graphics_context_set_fill_color(ctx, accent);
    graphics_fill_rect(ctx, GRect(cell.origin.x + 2, cell.origin.y + 1,
                                  cell.size.w - 4, cell.size.h - 2),
                       4, GCornersAll);
  }

  GColor label_color = highlighted ? GColorBlack : GColorWhite;
  GColor count_color = highlighted ? GColorBlack : accent;

  char count_buf[8];
  snprintf(count_buf, sizeof(count_buf), "%02u", (unsigned)count);

  graphics_context_set_text_color(ctx, label_color);
  graphics_draw_text(ctx, label, label_font,
                     GRect(cell.origin.x + 5, cell.origin.y + 5, cell.size.w - 34, cell.size.h - 4),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

  graphics_context_set_text_color(ctx, count_color);
  graphics_draw_text(ctx, count_buf, count_font,
                     GRect(cell.origin.x + cell.size.w - 34, cell.origin.y + 1, 29, cell.size.h - 2),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
}

static void canvas_update_proc(Layer *layer, GContext *ctx) {
  GRect bounds = layer_get_bounds(layer);
  int16_t w = bounds.size.w;
  int16_t h = bounds.size.h;
  int16_t mid_x = w / 2;

  /* Background */
  graphics_context_set_fill_color(ctx, GColorBlack);
  graphics_fill_rect(ctx, bounds, 0, GCornerNone);

  /* Scoreboard Row 1: Set scores + [GP] badge */
  int16_t row1_h = 24;
  int16_t badge_w = 34;
  int16_t badge_h = 18;
  char sets_buf[40];
  format_set_scores(sets_buf, sizeof(sets_buf));

  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, sets_buf, fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
                     GRect(6, 2, w - badge_w - 14, row1_h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

  GRect badge_rect = GRect(w - badge_w - 5, 5, badge_w, badge_h);
  graphics_context_set_fill_color(ctx, GColorYellow);
  graphics_fill_rect(ctx, badge_rect, 3, GCornersAll);
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, "GP", fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                     GRect(badge_rect.origin.x, badge_rect.origin.y - 1, badge_w, badge_h + 2),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  /* Scoreboard Row 2: Large Game / Tiebreak / Match Complete score */
  int16_t scoreboard_h = 70;
  char score_buf[24];
  if (s_match_state.is_complete) {
    snprintf(score_buf, sizeof(score_buf), "%s",
             s_match_state.our_team_won ? "MATCH WON" : "MATCH LOST");
    graphics_context_set_text_color(ctx, s_match_state.our_team_won ? GColorMintGreen : GColorSunsetOrange);
    graphics_draw_text(ctx, score_buf, fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD),
                       GRect(4, 30, w - 8, 34),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  } else if (s_match_state.is_tiebreak) {
    snprintf(score_buf, sizeof(score_buf), "TB %u - %u",
             (unsigned)s_match_state.my_points, (unsigned)s_match_state.opp_points);
    graphics_context_set_text_color(ctx, GColorYellow);
    graphics_draw_text(ctx, score_buf, fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD),
                       GRect(4, 28, w - 8, 38),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  } else {
    snprintf(score_buf, sizeof(score_buf), "%s - %s",
             point_label(s_match_state.my_points), point_label(s_match_state.opp_points));
    graphics_context_set_text_color(ctx, GColorWhite);
    graphics_draw_text(ctx, score_buf, fonts_get_system_font(FONT_KEY_BITHAM_30_BLACK),
                       GRect(4, 26, w - 8, 40),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  }

  /* Dividers */
  int16_t footer_h = 26;
  int16_t footer_y = h - footer_h;
  graphics_context_set_stroke_color(ctx, GColorDarkGray);
  graphics_draw_line(ctx, GPoint(0, scoreboard_h), GPoint(w, scoreboard_h));
  graphics_draw_line(ctx, GPoint(0, footer_y), GPoint(w, footer_y));
  graphics_draw_line(ctx, GPoint(mid_x, scoreboard_h + 1), GPoint(mid_x, footer_y - 1));

  /* Column headers */
  int16_t header_y = scoreboard_h + 2;
  int16_t header_h = 20;
  graphics_context_set_text_color(ctx, GColorMintGreen);
  graphics_draw_text(ctx, "+ WON (UP)", fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                     GRect(2, header_y, mid_x - 4, header_h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  graphics_context_set_text_color(ctx, GColorSunsetOrange);
  graphics_draw_text(ctx, "- LOST (DN)", fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                     GRect(mid_x + 2, header_y, w - mid_x - 4, header_h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  /* 2-Column x 3-Row Semantically Fixed Stat Grid */
  int16_t grid_top = header_y + header_h + 2;
  int16_t row_h = (footer_y - grid_top - 2) / 3;

  static const PointOutcome k_left_outcomes[3] = {
    OUTCOME_ME_WINNER, OUTCOME_PARTNER_WINNER, OUTCOME_OPP_UE
  };
  static const char *k_left_labels[3] = { "Me W", "Ptr W", "Opp UE" };

  static const PointOutcome k_right_outcomes[3] = {
    OUTCOME_ME_UE, OUTCOME_PARTNER_UE, OUTCOME_OPP_WINNER
  };
  static const char *k_right_labels[3] = { "Me UE", "Ptr UE", "Opp W" };

  for (int row = 0; row < 3; row++) {
    int16_t y = grid_top + row * row_h;
    PointOutcome lo = k_left_outcomes[row];
    PointOutcome ro = k_right_outcomes[row];

    draw_stat_cell(ctx, GRect(0, y, mid_x, row_h),
                   k_left_labels[row], s_match_state.stats[lo],
                   GColorMintGreen, s_highlighted_outcome == lo);

    draw_stat_cell(ctx, GRect(mid_x + 1, y, w - mid_x - 1, row_h),
                   k_right_labels[row], s_match_state.stats[ro],
                   GColorSunsetOrange, s_highlighted_outcome == ro);
  }

  /* Footer Status Bar */
  if (s_show_back_hint) {
    graphics_context_set_fill_color(ctx, GColorYellow);
    graphics_fill_rect(ctx, GRect(0, footer_y + 1, w, footer_h - 1), 0, GCornerNone);
    graphics_context_set_text_color(ctx, GColorBlack);
    graphics_draw_text(ctx, "2x BACK to exit", fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                       GRect(4, footer_y + 4, w - 8, footer_h - 4),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  } else {
    graphics_context_set_text_color(ctx, GColorWhite);
    graphics_draw_text(ctx, s_last_action, fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                       GRect(6, footer_y + 4, w - 76, footer_h - 4),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

    graphics_context_set_text_color(ctx, GColorLightGray);
    graphics_draw_text(ctx, "SEL:Undo", fonts_get_system_font(FONT_KEY_GOTHIC_14),
                       GRect(w - 68, footer_y + 4, 62, footer_h - 4),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
  }
}

static void main_window_load(Window *window) {
  Layer *window_layer = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(window_layer);

  s_canvas_layer = layer_create(bounds);
  layer_set_update_proc(s_canvas_layer, canvas_update_proc);
  layer_add_child(window_layer, s_canvas_layer);
}

static void main_window_unload(Window *window) {
  (void)window;
  cancel_highlight_timer();
  cancel_cooldown_timer();
  cancel_back_hint_timer();
  if (s_canvas_layer) {
    layer_destroy(s_canvas_layer);
    s_canvas_layer = NULL;
  }
}

static void init(void) {
  scoring_log_init(&s_match_log, 1, (uint32_t)time(NULL),
                   FORMAT_BEST_OF_3, DEUCE_GOLDEN_POINT);
  scoring_replay(&s_match_log, &s_match_state);
  input_guard_init(&s_input_guard);

  s_main_window = window_create();
  window_set_background_color(s_main_window, GColorBlack);
  window_set_click_config_provider(s_main_window, click_config_provider);
  window_set_window_handlers(s_main_window, (WindowHandlers) {
    .load = main_window_load,
    .unload = main_window_unload
  });
  window_stack_push(s_main_window, true);
}

static void deinit(void) {
  if (s_main_window) {
    window_destroy(s_main_window);
    s_main_window = NULL;
  }
}

int main(void) {
  init();
  app_event_loop();
  deinit();
  return 0;
}
