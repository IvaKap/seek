/*
 * Seek — choosing what an auto-download wish should grab.
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * PURE, and deliberately so. The controller (data/autoDownloads.ts) decides
 * WHEN to run this and what to do with the answer; this file only answers one
 * question with no side effects: given everything a wish has found and the
 * filters it is judged by, which single file — if any — should be downloaded?
 *
 * It reuses `group.matches`, the exact predicate the manual search and the
 * wishlist view already filter with, rather than a second copy of the quality
 * rules. That matters most for the trap the request walks straight into: a
 * "minimum bitrate" gate must not reject FLAC, which advertises no bitrate.
 * `matches` already gets that right (RECON.md §4), so borrowing it means the
 * automatic path and the manual path can never disagree about what qualifies.
 *
 * The gate runs on SELF-REPORTED attributes — all that exists before the file
 * is on disk. That is exactly why the pipeline then decodes and analyses the
 * file and hands it to a person: the spectrogram is the check the peer cannot
 * fake, and it is the human's to read, never an automatic accept.
 */

import { matches, terms } from './group.ts';
import { EMPTY_FILTERS } from './types.ts';
import type { Filters, SourceFile, WishFilters } from './types.ts';
import { judge, pickSource } from './preferences.ts';
import type { DownloadPrefs } from './preferences.ts';

/**
 * Turn a wish's stored filters (arrays and strings, as they travel on the wire)
 * into the runtime `Filters` `matches` expects (a format Set). A wish with no
 * filters of its own is judged by the defaults — which accept anything except
 * buddy-only results, the one thing that cannot be downloaded at all.
 */
export function toFilters(w: WishFilters | null): Filters {
  if (!w) return EMPTY_FILTERS;
  return {
    formats: new Set(w.formats),
    losslessOnly: w.losslessOnly,
    minBitrate: w.minBitrate,
    durationMin: w.durationMin,
    durationMax: w.durationMax,
    sizeMin: w.sizeMin,
    sizeMax: w.sizeMax,
    excludeTranscodes: w.excludeTranscodes,
    freeSlotsOnly: w.freeSlotsOnly,
    minSpeed: w.minSpeed,
    maxQueue: w.maxQueue,
    include: w.include,
    exclude: w.exclude,
    hidePrivate: w.hidePrivate,
  };
}

/**
 * The best qualifying file for a wish, or null if nothing it found passes.
 * "Best" is `SourceFile.score` — the same combined ranking the search sorts by —
 * unless "Prefer lossless" is on, when it is the best lossless one, exactly as
 * for a manual Get.
 */
export function pickAutoCandidate(
  sources: SourceFile[],
  filters: WishFilters | null,
  rules?: DownloadPrefs,
): SourceFile | null {
  const f = toFilters(filters);
  const include = terms(f.include);
  const exclude = terms(f.exclude);
  const pool = sources.filter((s) => matches(s, f, include, exclude));
  return pool.length > 0
    ? pickSource(pool, rules ?? { preferLossless: false, minBitrate: 0, rejectTranscodes: false })
    : null;
}

/** Settings → Downloads: the general rules plus the auto-download ones. */
export interface AutoRules extends DownloadPrefs {
  autoLosslessOnly: boolean;
  autoMinBitrate: number;
  autoMinCutoffKhz: number;
}

/**
 * Good enough to fetch with nobody looking? Stricter than `judge` in one way: a
 * lossy file that states no bitrate fails a floor, since it cannot show it
 * clears it. Lossless always clears it (RECON.md §4).
 */
function passesAuto(s: SourceFile, rules: AutoRules): boolean {
  if (!judge(s, rules).allowed) return false;
  if (s.quality.lossless) return true;
  return !rules.autoLosslessOnly && (s.bitrate ?? 0) >= rules.autoMinBitrate;
}

/**
 * Does the finished file's spectrum stop below the limit? Only a measured shelf
 * counts: no shelf means no evidence, and quiet music must not fail for it.
 * This can pass a file over, never approve one.
 */
export function failsCutoff(cutoffHz: number | null, minKhz: number): boolean {
  return minKhz > 0 && cutoffHz !== null && cutoffHz < minKhz * 1000;
}

/** A file turned down for a wish, by you or by the cutoff rule. */
export interface RejectedFile { query: string; path: string; size: number; bitrate: number }

function baseName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1).toLowerCase();
}

/**
 * Is this the file that was turned down, offered by someone else? One bad rip
 * circulates under many users, and remembering only user + path fetched it from
 * each of them in turn. Same size is the same file; same name is taken to be
 * the same rip unless it claims a higher bitrate.
 */
export function sameFile(s: SourceFile, r: RejectedFile): boolean {
  if (r.size > 0 && s.size === r.size) return true;
  return baseName(s.path) === baseName(r.path) && (s.bitrate ?? 0) <= r.bitrate;
}

/**
 * The key a file is skipped under, for one wish.
 *
 * Reject used to drop the claim and nothing else, so the planner — reading the
 * same results — picked the very same file again on the next pass, and a file
 * that failed to download came straight back the same way. Rejected and failed
 * files are now remembered per wish (see `autoDownloads.ts`) and passed in as
 * `skipped`. Per wish, because the same file can be wrong for one wish and
 * right for another.
 */
export function skipKey(query: string, user: string, path: string): string {
  return `${query}\n${user}\n${path}`;
}

/** A wish, reduced to what the planner needs to know about it. */
export interface AutoWish {
  query: string;
  auto: boolean;
  filters: WishFilters | null;
}

/** One download the controller should start: a wish and the file to grab for it. */
export interface AutoPlanItem { query: string; source: SourceFile; }

/**
 * Decide which auto-downloads to START right now. PURE — the whole decision, so
 * it can be tested without a socket, a clock, or React.
 *
 * The rules, in order:
 *   - only wishes with auto on;
 *   - never a wish that already has a claim (in flight or awaiting review) —
 *     this is the guard that stops a re-run re-downloading the same item, and
 *     the reason "stop searching once a candidate is downloaded" needs no actual
 *     stopping: upstream keeps searching, we simply stop acting;
 *   - at most `slotsFree` at once, so a wall of auto-wishes cannot open a
 *     hundred transfers on one interval tick.
 */
export function planAutoDownloads(
  wishes: AutoWish[],
  sourcesByQuery: Record<string, SourceFile[]>,
  claimedQueries: ReadonlySet<string>,
  slotsFree: number,
  /** `skipKey`s of files already rejected or failed for that wish. */
  skipped: ReadonlySet<string> = new Set(),
  /** Settings → Downloads. Auto-download used to apply only the wish's own
   *  filters, so with "Reject suspected transcodes" on it still grabbed one. */
  rules?: AutoRules,
  /** Files turned down: skipped whoever offers them. */
  rejected: RejectedFile[] = [],
): AutoPlanItem[] {
  if (slotsFree <= 0) return [];
  const plan: AutoPlanItem[] = [];
  for (const w of wishes) {
    if (!w.auto || claimedQueries.has(w.query)) continue;
    const turnedDown = rejected.filter((r) => r.query === w.query);
    const candidates = (sourcesByQuery[w.query] ?? [])
      .filter((s) => !skipped.has(skipKey(w.query, s.user, s.path)))
      .filter((s) => !turnedDown.some((r) => sameFile(s, r)))
      .filter((s) => !rules || passesAuto(s, rules));
    const source = pickAutoCandidate(candidates, w.filters, rules);
    if (!source) continue;
    plan.push({ query: w.query, source });
    if (plan.length >= slotsFree) break;
  }
  return plan;
}
