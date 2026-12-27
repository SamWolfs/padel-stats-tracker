#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "app_state.h"
#include "scoring.h"

const char *ui_format_deuce_badge(DeuceRule rule);
const char *ui_format_deuce_rule_label(DeuceRule rule);
const char *ui_format_match_format_label(MatchFormat format);
const char *ui_format_match_format_short(MatchFormat format);
const char *ui_format_point_label(uint8_t pts);

bool ui_format_mapping_crosses_polarity(const PointOutcome button_map[GESTURE_COUNT]);
const char *ui_format_won_column_header(const PointOutcome button_map[GESTURE_COUNT]);
const char *ui_format_lost_column_header(const PointOutcome button_map[GESTURE_COUNT]);

void ui_format_set_scores(const DerivedMatchState *state, char *buf, size_t buf_size);
void ui_format_score_line(const ActiveMatchLog *log, const DerivedMatchState *state,
                          char *buf, size_t buf_size);
void ui_format_net_diff(int16_t diff, char *buf, size_t buf_size);
