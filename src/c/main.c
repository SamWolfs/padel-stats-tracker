#include <pebble.h>
#include <stdio.h>
#include <string.h>

#include "app_state.h"
#include "haptics.h"
#include "input_guard.h"
#include "scoring.h"
#include "storage.h"
#include "sync.h"
#include "ui_confirm.h"
#include "ui_format.h"
#include "ui_menu.h"
#include "ui_settings.h"
#include "ui_summary.h"
#include "watch_settings.h"

#define MULTI_CLICK_TIMEOUT_MS 280U
#define LONG_CLICK_DELAY_MS 500U
#define SELECT_LONG_CLICK_DELAY_MS 800U
#define HIGHLIGHT_DURATION_MS 1500U

static Window *s_main_window;
static Layer *s_canvas_layer;

static StorageStore s_storage;
static SyncManager s_sync;
static ActiveMatchLog s_match_log;
static DerivedMatchState s_match_state;
static InputGuard s_input_guard;
static WatchSettings s_settings;
static const char *s_pending_archive_footer = "Match Saved";

static PointOutcome s_highlighted_outcome = OUTCOME_COUNT;
static AppTimer *s_highlight_timer = NULL;
static AppTimer *s_cooldown_timer = NULL;
static bool s_show_back_hint = false;
static AppTimer *s_back_hint_timer = NULL;
static bool s_show_cap_warning = false;
static char s_last_action[28] = "Ready";

static AppContext s_app_ctx;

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

static void persist_active_match(void) {
  StorageResult res = storage_save_active_match(&s_storage, &s_match_log);
  if (res != STORAGE_OK) {
    APP_LOG(APP_LOG_LEVEL_ERROR, "persist_active_match failed err=%d len=%u",
            (int)res, (unsigned)s_match_log.history_len);
  }
}

static void start_fresh_match(const char *footer_text) {
  cancel_highlight_timer();
  cancel_cooldown_timer();
  cancel_back_hint_timer();
  input_guard_init(&s_input_guard);
  s_highlighted_outcome = OUTCOME_COUNT;
  s_show_back_hint = false;
  s_show_cap_warning = false;

  uint32_t now = (uint32_t)time(NULL);
  uint32_t new_id = storage_next_match_id(&s_storage, now);
  scoring_log_init(&s_match_log, new_id, now,
                   s_settings.default_format, s_settings.default_deuce_rule);
  scoring_replay(&s_match_log, &s_match_state);
  persist_active_match();
  snprintf(s_last_action, sizeof(s_last_action), "%s", footer_text);

  ui_confirm_queue_full_pop_if_open();
  ui_confirm_discard_pop_if_open();
  ui_summary_pop_if_open();
  ui_menu_pop_if_open();
  request_redraw();

  APP_LOG(APP_LOG_LEVEL_INFO, "match reset id=%u fmt=%d deuce=%d pending=%u",
          (unsigned)s_match_log.match_id,
          (int)s_match_log.format,
          (int)s_match_log.deuce_rule,
          (unsigned)storage_queue_count(&s_storage));
}

static void perform_undo(void) {
  if (!scoring_undo_point(&s_match_log, &s_match_state)) {
    /* Silent no-op at zero points */
    return;
  }

  persist_active_match();

  cancel_cooldown_timer();
  input_guard_clear_point_cooldown(&s_input_guard);
  cancel_highlight_timer();
  s_highlighted_outcome = OUTCOME_COUNT;
  s_show_cap_warning = false;
  haptics_play_undo(s_settings.haptics_enabled);

  if (s_match_log.history_len == 0) {
    snprintf(s_last_action, sizeof(s_last_action), "Ready");
  } else {
    snprintf(s_last_action, sizeof(s_last_action), "Last: Undo");
  }

  APP_LOG(APP_LOG_LEVEL_INFO,
          "undo len=%u set=%u games=%u-%u pts=%u-%u tb=%d stb=%d complete=%d",
          (unsigned)s_match_log.history_len,
          (unsigned)s_match_state.current_set,
          (unsigned)s_match_state.sets[s_match_state.current_set].my_games,
          (unsigned)s_match_state.sets[s_match_state.current_set].opp_games,
          (unsigned)s_match_state.my_points,
          (unsigned)s_match_state.opp_points,
          (int)s_match_state.is_tiebreak,
          (int)s_match_state.is_super_tiebreak,
          (int)s_match_state.is_complete);

  request_redraw();
}

static uint8_t get_pending_sync_count(void) {
  return storage_queue_count(&s_storage);
}

static void on_undo_match_point(void) {
  perform_undo();
}

static void archive_current_match(bool drop_oldest, const char *footer_text);

static void on_confirm_drop_oldest_and_save(void) {
  archive_current_match(true, s_pending_archive_footer);
}

static void archive_current_match(bool drop_oldest, const char *footer_text) {
  if (s_match_log.history_len == 0) {
    return;
  }
  MatchStatus status = scoring_get_match_status(&s_match_log, &s_match_state);
  uint32_t end_ts = (uint32_t)time(NULL);
  StorageResult res = storage_queue_enqueue(&s_storage, &s_match_log,
                                            status, end_ts, drop_oldest);
  if (res == STORAGE_ERR_QUEUE_FULL) {
    APP_LOG(APP_LOG_LEVEL_WARNING, "archive blocked: queue full (%u/%u)",
            (unsigned)storage_queue_count(&s_storage), (unsigned)MAX_SYNC_QUEUE);
    haptics_play_warning(s_settings.haptics_enabled);
    s_pending_archive_footer = footer_text;
    ui_confirm_queue_full_push(&s_app_ctx, on_confirm_drop_oldest_and_save);
    return;
  }
  if (res != STORAGE_OK) {
    APP_LOG(APP_LOG_LEVEL_ERROR, "archive failed err=%d id=%u",
            (int)res, (unsigned)s_match_log.match_id);
    haptics_play_warning(s_settings.haptics_enabled);
    return;
  }

  APP_LOG(APP_LOG_LEVEL_INFO,
          "archived id=%u status=%d len=%u pending=%u drop=%d",
          (unsigned)s_match_log.match_id,
          (int)status,
          (unsigned)s_match_log.history_len,
          (unsigned)storage_queue_count(&s_storage),
          (int)drop_oldest);
  start_fresh_match(footer_text);
  sync_flush(&s_sync);
}

static void on_save_and_new_match(void) {
  archive_current_match(false, "New Match");
}

static void on_finish_and_save(void) {
  archive_current_match(false, "Match Saved");
}

static void on_discard_and_reset(void) {
  APP_LOG(APP_LOG_LEVEL_INFO, "discard_and_reset id=%u len=%u",
          (unsigned)s_match_log.match_id, (unsigned)s_match_log.history_len);
  start_fresh_match("Match Reset");
}

static void on_settings_changed(void) {
  if (!s_settings.haptics_enabled) {
    vibes_cancel();
  }
  bool applied = scoring_apply_rule_defaults(&s_match_log, &s_match_state,
                                             s_settings.default_format,
                                             s_settings.default_deuce_rule);
  StorageResult res = storage_save_settings(&s_storage, &s_settings);
  if (res != STORAGE_OK) {
    APP_LOG(APP_LOG_LEVEL_ERROR, "storage_save_settings failed err=%d", (int)res);
  }
  if (applied) {
    persist_active_match();
  }
  APP_LOG(APP_LOG_LEVEL_INFO, "settings_changed applied_now=%d saved=%d",
          (int)applied, (int)(res == STORAGE_OK));
  request_redraw();
}

static bool read_tuple_int32(const Tuple *t, int32_t *out) {
  if (!t || !out) {
    return false;
  }
  if (t->type == TUPLE_INT) {
    if (t->length == 1) {
      *out = (int32_t)t->value->int8;
      return true;
    }
    if (t->length == 2) {
      *out = (int32_t)t->value->int16;
      return true;
    }
    if (t->length == 4) {
      *out = t->value->int32;
      return true;
    }
    return false;
  }
  if (t->type == TUPLE_UINT) {
    if (t->length == 1) {
      *out = (int32_t)t->value->uint8;
      return true;
    }
    if (t->length == 2) {
      *out = (int32_t)t->value->uint16;
      return true;
    }
    if (t->length == 4) {
      *out = (int32_t)t->value->uint32;
      return true;
    }
    return false;
  }
  return false;
}

static void on_app_message_inbox(DictionaryIterator *iterator, void *ctx) {
  (void)ctx;
  if (!iterator) {
    return;
  }

  Tuple *t_fmt = dict_find(iterator, MESSAGE_KEY_CFG_FORMAT);
  Tuple *t_deuce = dict_find(iterator, MESSAGE_KEY_CFG_DEUCE);
  Tuple *t_hap = dict_find(iterator, MESSAGE_KEY_CFG_HAPTICS);
  Tuple *t_map = dict_find(iterator, MESSAGE_KEY_CFG_BUTTON_MAP);

  if (!t_fmt && !t_deuce && !t_hap && !t_map) {
    return;
  }

  int32_t fmt = -1;
  int32_t deuce = -1;
  int32_t hap = -1;
  WatchSettings incoming;
  bool valid = read_tuple_int32(t_fmt, &fmt) &&
               read_tuple_int32(t_deuce, &deuce) &&
               read_tuple_int32(t_hap, &hap) &&
               t_map && t_map->type == TUPLE_BYTE_ARRAY &&
               watch_settings_decode_and_validate(fmt, deuce, hap,
                                                  t_map->value->data,
                                                  (size_t)t_map->length,
                                                  &incoming);
  if (!valid) {
    APP_LOG(APP_LOG_LEVEL_WARNING, "settings_rx rejected invalid payload");
    return;
  }

  bool rules_applied_now = false;
  if (!watch_settings_apply(&s_storage, &s_settings, &s_match_log, &s_match_state,
                            &incoming, &rules_applied_now)) {
    APP_LOG(APP_LOG_LEVEL_WARNING, "settings_rx apply failed");
    return;
  }

  if (!s_settings.haptics_enabled) {
    vibes_cancel();
  }

  ui_settings_notify_updated();
  request_redraw();

  APP_LOG(APP_LOG_LEVEL_INFO,
          "settings_rx rules_now=%d fmt=%d/%d deuce=%d/%d hap=%d",
          (int)rules_applied_now,
          (int)s_settings.default_format,
          (int)s_match_log.format,
          (int)s_settings.default_deuce_rule,
          (int)s_match_log.deuce_rule,
          (int)s_settings.haptics_enabled);
  APP_LOG(APP_LOG_LEVEL_INFO,
          "settings_map cross_pol=%d map=%d,%d,%d,%d,%d,%d",
          (int)ui_format_mapping_crosses_polarity(s_settings.button_map),
          (int)s_settings.button_map[0],
          (int)s_settings.button_map[1],
          (int)s_settings.button_map[2],
          (int)s_settings.button_map[3],
          (int)s_settings.button_map[4],
          (int)s_settings.button_map[5]);
}

static void on_sync_state_changed(uint8_t pending_count, SyncState state, void *ctx) {
  (void)ctx;
  request_redraw();
  ui_menu_notify_sync_updated(state == SYNC_IN_FLIGHT, pending_count);
}

static void on_sync_now(void) {
  APP_LOG(APP_LOG_LEVEL_INFO, "sync_now requested pending=%u",
          (unsigned)get_pending_sync_count());
  sync_flush(&s_sync);
}

static void handle_point_gesture(ButtonGesture gesture) {
  if (!input_guard_allow_point(&s_input_guard)) {
    APP_LOG(APP_LOG_LEVEL_INFO, "cooldown suppressed gesture=%d", (int)gesture);
    return;
  }

  if (s_match_state.is_complete) {
    APP_LOG(APP_LOG_LEVEL_INFO, "point rejected match_complete=1 len=%u",
            (unsigned)s_match_log.history_len);
    return;
  }

  if (scoring_is_at_capacity(&s_match_log)) {
    s_show_cap_warning = true;
    snprintf(s_last_action, sizeof(s_last_action), "512-pt cap!");
    haptics_play_warning(s_settings.haptics_enabled);
    APP_LOG(APP_LOG_LEVEL_INFO, "cap_warning rejected history_len=%u",
            (unsigned)s_match_log.history_len);
    request_redraw();
    return;
  }

  PointOutcome outcome = s_settings.button_map[gesture];
  PointMilestone milestone = MILESTONE_NONE;
  if (!scoring_record_point(&s_match_log, &s_match_state, outcome, &milestone)) {
    return;
  }

  persist_active_match();

  input_guard_start_point_cooldown(&s_input_guard);
  cancel_cooldown_timer();
  s_cooldown_timer = app_timer_register(POINT_COOLDOWN_MS, cooldown_timer_callback, NULL);

  haptics_play_outcome(outcome, milestone, s_settings.haptics_enabled);

  s_highlighted_outcome = outcome;
  cancel_highlight_timer();
  s_highlight_timer = app_timer_register(HIGHLIGHT_DURATION_MS, highlight_timer_callback, NULL);

  if (scoring_is_at_capacity(&s_match_log) && !s_match_state.is_complete) {
    s_show_cap_warning = true;
    snprintf(s_last_action, sizeof(s_last_action), "512-pt cap!");
  } else if (s_match_state.is_complete) {
    if (s_match_log.format == FORMAT_OPEN_ENDED) {
      snprintf(s_last_action, sizeof(s_last_action), "5 Sets Done");
    } else {
      snprintf(s_last_action, sizeof(s_last_action), "%s",
               s_match_state.our_team_won ? "Match Won!" : "Match Lost");
    }
  } else if (milestone == MILESTONE_SET_WON) {
    snprintf(s_last_action, sizeof(s_last_action), "Set! %s", outcome_short_label(outcome));
  } else {
    snprintf(s_last_action, sizeof(s_last_action), "Last: %s", outcome_short_label(outcome));
  }

  APP_LOG(APP_LOG_LEVEL_INFO,
          "point outcome=%s len=%u set=%u games=%u-%u pts=%u-%u tb=%d stb=%d complete=%d",
          outcome_short_label(outcome),
          (unsigned)s_match_log.history_len,
          (unsigned)s_match_state.current_set,
          (unsigned)s_match_state.sets[s_match_state.current_set].my_games,
          (unsigned)s_match_state.sets[s_match_state.current_set].opp_games,
          (unsigned)s_match_state.my_points,
          (unsigned)s_match_state.opp_points,
          (int)s_match_state.is_tiebreak,
          (int)s_match_state.is_super_tiebreak,
          (int)s_match_state.is_complete);

  request_redraw();

  if (s_match_state.is_complete) {
    ui_summary_push(&s_app_ctx, true);
  }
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
  perform_undo();
}

static void select_long_click_handler(ClickRecognizerRef recognizer, void *context) {
  (void)recognizer;
  (void)context;
  APP_LOG(APP_LOG_LEVEL_INFO, "select long-press: opening Match Menu");
  ui_menu_push(&s_app_ctx);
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
  window_long_click_subscribe(BUTTON_ID_SELECT, SELECT_LONG_CLICK_DELAY_MS,
                              select_long_click_handler, NULL);

  window_single_click_subscribe(BUTTON_ID_BACK, back_single_click_handler);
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
  bool three_digits = count >= 100;
  GFont active_count_font = three_digits ? label_font : count_font;
  int16_t count_y = three_digits ? (cell.origin.y + 5) : (cell.origin.y + 1);
  int16_t count_w = three_digits ? 36 : 29;

  graphics_context_set_text_color(ctx, label_color);
  graphics_draw_text(ctx, label, label_font,
                     GRect(cell.origin.x + 5, cell.origin.y + 5, cell.size.w - count_w - 7, cell.size.h - 4),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

  graphics_context_set_text_color(ctx, count_color);
  graphics_draw_text(ctx, count_buf, active_count_font,
                     GRect(cell.origin.x + cell.size.w - count_w - 4, count_y, count_w, cell.size.h - 2),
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

  /* Scoreboard Row 1: Set scores + active Deuce Rule badge + optional unsynced dot */
  int16_t row1_h = 24;
  int16_t badge_w = 30;
  int16_t badge_h = 18;
  uint8_t pending_sync = get_pending_sync_count();
  int16_t dot_space = pending_sync > 0 ? 12 : 0;

  char sets_buf[40];
  ui_format_set_scores(&s_match_state, sets_buf, sizeof(sets_buf));

  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, sets_buf, fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
                     GRect(6, 2, w - badge_w - dot_space - 14, row1_h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

  GRect badge_rect = GRect(w - badge_w - dot_space - 5, 5, badge_w, badge_h);
  GColor badge_bg = (s_match_log.deuce_rule == DEUCE_ADVANTAGE)
                        ? GColorCyan
                        : GColorYellow;
  graphics_context_set_fill_color(ctx, badge_bg);
  graphics_fill_rect(ctx, badge_rect, 3, GCornersAll);
  graphics_context_set_text_color(ctx, GColorBlack);
  graphics_draw_text(ctx, ui_format_deuce_badge(s_match_log.deuce_rule),
                     fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                     GRect(badge_rect.origin.x, badge_rect.origin.y - 1, badge_w, badge_h + 2),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  if (pending_sync > 0) {
    graphics_context_set_fill_color(ctx, GColorOrange);
    graphics_fill_circle(ctx, GPoint(w - 8, 14), 4);
  }

  /* Scoreboard Row 2: Large Game / Advantage / Tiebreak / Super-Tiebreak / Match Complete */
  int16_t scoreboard_h = 70;
  char score_buf[24];
  ui_format_score_line(&s_match_log, &s_match_state, score_buf, sizeof(score_buf));

  if (s_match_state.is_complete) {
    GColor color = GColorYellow;
    if (s_match_log.format != FORMAT_OPEN_ENDED) {
      color = s_match_state.our_team_won ? GColorMintGreen : GColorSunsetOrange;
    }
    graphics_context_set_text_color(ctx, color);
    graphics_draw_text(ctx, score_buf, fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD),
                       GRect(4, 30, w - 8, 34),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  } else if (s_match_state.is_super_tiebreak) {
    graphics_context_set_text_color(ctx, GColorCyan);
    graphics_draw_text(ctx, score_buf, fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD),
                       GRect(4, 28, w - 8, 38),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  } else if (s_match_state.is_tiebreak) {
    graphics_context_set_text_color(ctx, GColorYellow);
    graphics_draw_text(ctx, score_buf, fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD),
                       GRect(4, 28, w - 8, 38),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  } else if (s_match_state.my_points >= 4 || s_match_state.opp_points >= 4) {
    graphics_context_set_text_color(ctx, GColorCyan);
    graphics_draw_text(ctx, score_buf, fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD),
                       GRect(4, 28, w - 8, 38),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  } else {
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
  graphics_draw_text(ctx, ui_format_won_column_header(s_settings.button_map),
                     fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                     GRect(2, header_y, mid_x - 4, header_h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);

  graphics_context_set_text_color(ctx, GColorSunsetOrange);
  graphics_draw_text(ctx, ui_format_lost_column_header(s_settings.button_map),
                     fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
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
  } else if (s_show_cap_warning || scoring_is_at_capacity(&s_match_log)) {
    graphics_context_set_fill_color(ctx, GColorSunsetOrange);
    graphics_fill_rect(ctx, GRect(0, footer_y + 1, w, footer_h - 1), 0, GCornerNone);
    graphics_context_set_text_color(ctx, GColorBlack);
    graphics_draw_text(ctx, "512-PT CAP! Undo/Menu", fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                       GRect(4, footer_y + 4, w - 8, footer_h - 4),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  } else {
    graphics_context_set_text_color(ctx, GColorWhite);
    graphics_draw_text(ctx, s_last_action, fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
                       GRect(6, footer_y + 4, w - 82, footer_h - 4),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

    graphics_context_set_text_color(ctx, GColorLightGray);
    graphics_draw_text(ctx, "Hold:Menu", fonts_get_system_font(FONT_KEY_GOTHIC_14),
                       GRect(w - 74, footer_y + 4, 68, footer_h - 4),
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

static void main_window_appear(Window *window) {
  (void)window;
  request_redraw();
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
  storage_init(&s_storage, storage_pebble_backend());
  bool restored_settings = storage_load_settings(&s_storage, &s_settings);
  bool restored_active = storage_load_active_match(&s_storage, &s_match_log);

  if (restored_active) {
    scoring_replay(&s_match_log, &s_match_state);
    if (s_match_log.history_len == 0) {
      if (scoring_apply_rule_defaults(&s_match_log, &s_match_state,
                                      s_settings.default_format,
                                      s_settings.default_deuce_rule)) {
        persist_active_match();
      }
      snprintf(s_last_action, sizeof(s_last_action), "Ready");
    } else if (scoring_is_at_capacity(&s_match_log) && !s_match_state.is_complete) {
      s_show_cap_warning = true;
      snprintf(s_last_action, sizeof(s_last_action), "512-pt cap!");
    } else if (s_match_state.is_complete) {
      if (s_match_log.format == FORMAT_OPEN_ENDED) {
        snprintf(s_last_action, sizeof(s_last_action), "5 Sets Done");
      } else {
        snprintf(s_last_action, sizeof(s_last_action), "%s",
                 s_match_state.our_team_won ? "Match Won!" : "Match Lost");
      }
    } else {
      snprintf(s_last_action, sizeof(s_last_action), "Restored");
    }
  } else {
    uint32_t now = (uint32_t)time(NULL);
    uint32_t id = storage_next_match_id(&s_storage, now);
    scoring_log_init(&s_match_log, id, now,
                     s_settings.default_format, s_settings.default_deuce_rule);
    scoring_replay(&s_match_log, &s_match_state);
    persist_active_match();
    snprintf(s_last_action, sizeof(s_last_action), "Ready");
  }

  input_guard_init(&s_input_guard);

  APP_LOG(APP_LOG_LEVEL_INFO,
          "init active=%d cfg=%d id=%u len=%u pending=%u",
          (int)restored_active,
          (int)restored_settings,
          (unsigned)s_match_log.match_id,
          (unsigned)s_match_log.history_len,
          (unsigned)storage_queue_count(&s_storage));
  APP_LOG(APP_LOG_LEVEL_INFO,
          "init_cfg fmt=%d deuce=%d haptics=%d persist_max=%u",
          (int)s_match_log.format,
          (int)s_match_log.deuce_rule,
          (int)s_settings.haptics_enabled,
          (unsigned)persist_get_max_size());

  s_app_ctx = (AppContext) {
    .match_log = &s_match_log,
    .match_state = &s_match_state,
    .settings = &s_settings,
    .get_pending_sync_count = get_pending_sync_count,
    .on_undo_match_point = on_undo_match_point,
    .on_save_and_new_match = on_save_and_new_match,
    .on_finish_and_save = on_finish_and_save,
    .on_discard_and_reset = on_discard_and_reset,
    .on_settings_changed = on_settings_changed,
    .on_sync_now = on_sync_now
  };

  s_main_window = window_create();
  window_set_background_color(s_main_window, GColorBlack);
  window_set_click_config_provider(s_main_window, click_config_provider);
  window_set_window_handlers(s_main_window, (WindowHandlers) {
    .load = main_window_load,
    .appear = main_window_appear,
    .unload = main_window_unload
  });
  window_stack_push(s_main_window, true);

  if (restored_active && s_match_state.is_complete) {
    ui_summary_push(&s_app_ctx, true);
  }

  sync_pebble_init(&s_sync, &s_storage, on_sync_state_changed, NULL);
  sync_pebble_set_inbox_callback(on_app_message_inbox, NULL);
  if (!sync_flush(&s_sync)) {
    sync_pebble_send_watch_ready();
  }
}

static void deinit(void) {
  sync_pebble_deinit();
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
