# Padel Stats

Offline-capable padel match stat tracker and scorekeeper for Pebble Time 2, with
a phone companion for historic results and analysis.

## Match Structure

**Match**: A scored padel contest governed by a **Match Format** and
**Deuce Rule**, consisting of one or more **Sets** and ending once either side
satisfies the format's win condition (unless open-ended). _Avoid_: Session, game

**Match Format**: The rule set chosen at match start that determines how a
**Match** is won: Best of 3 (first to 2 **Sets**), Best of 3 with
**Super-Tiebreak**, or Open-Ended (continuous **Sets** with no automatic match
end). _Avoid_: Mode, match type

**Set**: A sequence of **Games** won by the first side to reach 6 games with a
2-game margin, or decided at 6-6 by a **Tiebreak** (7-6).

**Game**: A unit of scoring within a **Set** progressing 0, 15, 30, 40 to Game,
with 40-40 resolved by the match's **Deuce Rule**.

**Deuce Rule**: The rule fixed at match start governing 40-40 in a **Game**:
either **Golden Point** (default) or **Advantage**.

**Golden Point**: A **Deuce Rule** where the single **Point** played at 40-40
wins the **Game** immediately. _Avoid_: No-ad, sudden death

**Advantage**: A **Deuce Rule** where a side must win two consecutive **Points**
from 40-40 (`Ad-In` / `Ad-Out`) to win the **Game**. _Avoid_: Standard deuce, ad
scoring

**Tiebreak**: A deciding game played at 6-6 in a **Set**, won by the first side
to reach 7 **Points** with a 2-point margin. _Avoid_: Breaker, 7-point tiebreak

**Super-Tiebreak**: A single deciding tiebreak played in place of the 3rd
**Set** at 1-1 in sets, won by the first side to reach 10 **Points** with a
2-point margin. _Avoid_: Match tiebreak, champ tiebreak, 10-point tiebreak

## Teams & Point Outcomes

**Our Team**: The user's pair in a **Match**, split into **Me** and **Partner**
for stat attribution. _Avoid_: Home, Us, My Team

**Me**:
The watch wearer on **Our Team**.
_Avoid_: My, Self, Player 1

**Partner**:
The watch wearer's teammate on **Our Team**.
_Avoid_: Ptr, Teammate

**Opponents**: The opposing pair in a **Match**, tracked as a single unit
without distinguishing individual opposing players. _Avoid_: Opp, Away, Them

**Point**: A single rallied point within a **Game**, **Tiebreak**, or
**Super-Tiebreak**, resolved by exactly one **Point Outcome** (no server or
serve-side tracking). _Avoid_: Rally, event

**Point Outcome**: One of six mutually exclusive classifications of a **Point**,
combining who caused the outcome (**Me**, **Partner**, or **Opponents**) with
whether it was a **Winner** or an **Unforced Error**. _Avoid_: Action, stat,
point event

**Winner**: A **Point Outcome** where a shot wins the **Point** outright or
forces an unplayable reply (forced errors are merged into **Winners**). _Avoid_:
Forced error, clean winner

**Unforced Error**: A **Point Outcome** where a self-inflicted mistake
(including a double fault) loses the **Point** without being forced by the other
side. _Avoid_: UE, mistake, fault

**Net Differential**: The difference between **Winners** and **Unforced Errors**
(`Winners - Unforced Errors`) for **Me**, **Partner**, **Our Team**, or
**Opponents** across a **Set**, **Match**, or multiple matches. _Avoid_:
Plus/minus, ratio, score delta

## Analytics

**Match Timeline**: A point-by-point visual progression of a **Match**,
viewable as **Net Differential**, **Momentum**, or **Win Probability** /
**Clutch Impact**. _Avoid_: Performance graph, performance timeline

**Momentum**: Short-term directional form across recent **Points** in a
**Match**, contrasting **Our Team** and **Opponents**. _Avoid_: Streak chart,
form wave

**Win Probability**: The score-based likelihood that **Our Team** wins the
current **Match** (or current **Set** in **Open-Ended** format) assuming equal
point-win odds from the current scoreline. _Avoid_: Win chance, odds

**Point Importance**: The magnitude of the shift in **Win Probability** between
winning and losing the next **Point** from the current scoreline. _Avoid_:
Leverage, weight

**Clutch Point**: A **Point** played at **Golden Point**, **Advantage** deuce,
game point, set point, match point, or during a **Tiebreak** or
**Super-Tiebreak**. _Avoid_: Big point, pressure point

**Clutch Impact**: The cumulative **Win Probability** swing attributed to
**Me**, **Partner**, **Our Team**, or **Opponents** from the **Point Outcomes**
they end. _Avoid_: WPA, performance index, player score

**Bounce-Back Rate**: The share of **Points** won immediately following an
**Unforced Error** within the same **Set**. _Avoid_: Recovery rate, tilt rate

## Archive & Controls

**Match Record**: An archived **Match** saved after completion or early finish,
containing its **Point** history, **Match Status**, timestamps, and
companion-edited metadata (**Partner** name, **Opponents**, court, and notes).
_Avoid_: Match history entry, log, saved game

**Match Status**: The completion state of a **Match Record**: **Completed** (win
condition met; counts toward win/loss record), **Incomplete** (ended early
before the win condition), or **Open-Ended** (saved from an open-ended
**Match**). All three count toward stat averages, while only **Completed**
counts toward win/loss record. _Avoid_: Match state, result type

**Button Mapping**: A one-to-one assignment mapping each of the watch's six
up/down gestures to a distinct **Point Outcome**, with haptic feedback remaining
bound to the **Point Outcome**. _Avoid_: Keymap, shortcut, binding
