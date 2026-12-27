#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "scoring.h"

#define HAPTICS_MAX_SEGMENTS 8

/* Pure pattern builder (host-testable): returns number of segments written. */
size_t haptics_build_outcome_pattern(PointOutcome outcome, PointMilestone milestone,
                                     uint32_t *out_segments, size_t max_segments);
size_t haptics_build_undo_pattern(uint32_t *out_segments, size_t max_segments);
size_t haptics_build_warning_pattern(uint32_t *out_segments, size_t max_segments);

/* Watch haptic triggers (no-ops when enabled == false). */
void haptics_play_outcome(PointOutcome outcome, PointMilestone milestone, bool enabled);
void haptics_play_undo(bool enabled);
void haptics_play_warning(bool enabled);
