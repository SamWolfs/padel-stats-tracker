#include "haptics.h"

#ifdef PBL_SDK_3
#include <pebble.h>
#endif

static const uint32_t k_pat_me_winner[] = { 50 };
static const uint32_t k_pat_partner_winner[] = { 45, 50, 45 };
static const uint32_t k_pat_opp_ue[] = { 110, 50, 45 };
static const uint32_t k_pat_me_ue[] = { 200 };
static const uint32_t k_pat_partner_ue[] = { 150, 60, 150 };
static const uint32_t k_pat_opp_winner[] = { 220, 60, 120 };
static const uint32_t k_pat_undo[] = { 30, 35, 30, 35, 30 };
static const uint32_t k_pat_warning[] = { 120, 60, 120, 60, 120 };

/* Subtle double-tap celebratory pulse appended after a point haptic (pause, tap, pause, tap). */
static const uint32_t k_pat_set_milestone[] = { 120, 45, 50, 45 };
static const uint32_t k_pat_match_milestone[] = { 120, 60, 55, 60 };

static size_t append_segments(uint32_t *dst, size_t cur_len, size_t max_len,
                              const uint32_t *src, size_t src_len) {
  for (size_t i = 0; i < src_len && cur_len < max_len; i++) {
    dst[cur_len++] = src[i];
  }
  return cur_len;
}

size_t haptics_build_outcome_pattern(PointOutcome outcome, PointMilestone milestone,
                                     uint32_t *out_segments, size_t max_segments) {
  const uint32_t *base = NULL;
  size_t base_len = 0;

  switch (outcome) {
    case OUTCOME_ME_WINNER:
      base = k_pat_me_winner;
      base_len = sizeof(k_pat_me_winner) / sizeof(k_pat_me_winner[0]);
      break;
    case OUTCOME_PARTNER_WINNER:
      base = k_pat_partner_winner;
      base_len = sizeof(k_pat_partner_winner) / sizeof(k_pat_partner_winner[0]);
      break;
    case OUTCOME_OPP_UE:
      base = k_pat_opp_ue;
      base_len = sizeof(k_pat_opp_ue) / sizeof(k_pat_opp_ue[0]);
      break;
    case OUTCOME_ME_UE:
      base = k_pat_me_ue;
      base_len = sizeof(k_pat_me_ue) / sizeof(k_pat_me_ue[0]);
      break;
    case OUTCOME_PARTNER_UE:
      base = k_pat_partner_ue;
      base_len = sizeof(k_pat_partner_ue) / sizeof(k_pat_partner_ue[0]);
      break;
    case OUTCOME_OPP_WINNER:
      base = k_pat_opp_winner;
      base_len = sizeof(k_pat_opp_winner) / sizeof(k_pat_opp_winner[0]);
      break;
    default:
      return 0;
  }

  size_t len = append_segments(out_segments, 0, max_segments, base, base_len);
  if (milestone == MILESTONE_SET_WON) {
    len = append_segments(out_segments, len, max_segments,
                          k_pat_set_milestone,
                          sizeof(k_pat_set_milestone) / sizeof(k_pat_set_milestone[0]));
  } else if (milestone == MILESTONE_MATCH_WON) {
    len = append_segments(out_segments, len, max_segments,
                          k_pat_match_milestone,
                          sizeof(k_pat_match_milestone) / sizeof(k_pat_match_milestone[0]));
  }
  return len;
}

size_t haptics_build_undo_pattern(uint32_t *out_segments, size_t max_segments) {
  return append_segments(out_segments, 0, max_segments,
                         k_pat_undo, sizeof(k_pat_undo) / sizeof(k_pat_undo[0]));
}

size_t haptics_build_warning_pattern(uint32_t *out_segments, size_t max_segments) {
  return append_segments(out_segments, 0, max_segments,
                         k_pat_warning, sizeof(k_pat_warning) / sizeof(k_pat_warning[0]));
}

#ifdef PBL_SDK_3
static uint32_t s_vibe_segments[HAPTICS_MAX_SEGMENTS];

static void play_segments(size_t count) {
  if (count == 0) {
    return;
  }
  VibePattern pat = {
    .durations = s_vibe_segments,
    .num_segments = (uint32_t)count
  };
  vibes_enqueue_custom_pattern(pat);
}
#endif

void haptics_play_outcome(PointOutcome outcome, PointMilestone milestone, bool enabled) {
  if (!enabled) {
#ifdef PBL_SDK_3
    APP_LOG(APP_LOG_LEVEL_INFO, "haptic silenced type=outcome outcome=%d milestone=%d",
            (int)outcome, (int)milestone);
#else
    (void)outcome;
    (void)milestone;
#endif
    return;
  }
#ifdef PBL_SDK_3
  size_t len = haptics_build_outcome_pattern(outcome, milestone,
                                             s_vibe_segments, HAPTICS_MAX_SEGMENTS);
  APP_LOG(APP_LOG_LEVEL_INFO, "haptic outcome=%d milestone=%d segs=%u",
          (int)outcome, (int)milestone, (unsigned)len);
  play_segments(len);
#else
  (void)outcome;
  (void)milestone;
#endif
}

void haptics_play_undo(bool enabled) {
  if (!enabled) {
#ifdef PBL_SDK_3
    APP_LOG(APP_LOG_LEVEL_INFO, "haptic silenced type=undo");
#endif
    return;
  }
#ifdef PBL_SDK_3
  size_t len = haptics_build_undo_pattern(s_vibe_segments, HAPTICS_MAX_SEGMENTS);
  APP_LOG(APP_LOG_LEVEL_INFO, "haptic undo segs=%u", (unsigned)len);
  play_segments(len);
#endif
}

void haptics_play_warning(bool enabled) {
  if (!enabled) {
#ifdef PBL_SDK_3
    APP_LOG(APP_LOG_LEVEL_INFO, "haptic silenced type=warning");
#endif
    return;
  }
#ifdef PBL_SDK_3
  size_t len = haptics_build_warning_pattern(s_vibe_segments, HAPTICS_MAX_SEGMENTS);
  APP_LOG(APP_LOG_LEVEL_INFO, "haptic warning segs=%u", (unsigned)len);
  play_segments(len);
#endif
}
