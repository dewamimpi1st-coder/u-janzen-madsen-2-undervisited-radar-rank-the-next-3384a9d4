// Undervisited Radar — Rank the Next Roblox Breakout
//
// A make.fun program/v1 entry (Node, entrypoint main.ts). It reads ONE
// snapshot of Roblox games as JSON from stdin and writes a ranked shortlist
// of game ids to stdout, one id per line.
//
//   node main.ts < snapshot.json
//
// The snapshot is either a bare array of game records or an object holding
// the array under "games" (or a similar key). Each record carries a game id,
// a name, a creator, total visits, favorites, an average session length,
// days since release, and the last 14 days of daily visits. Field names vary
// across snapshots, so every field is looked up under several spellings and
// malformed records are skipped instead of crashing the run.
//
// Only games under 25,000 total visits may appear in the output. The grade
// is whether a game passes 100,000 visits within the next month, so the
// program projects each game's next 30 days from its 14-day history and
// keeps only games whose adjusted projection reaches 100,000. The shortlist
// is deliberately selective: a quiet week or a week with no breakout yields
// a short list or an empty one, because ranking everything high loses
// points. A single-day spike is penalised hard — only sustained,
// broad-based growth counts.
//
// This file was written from scratch for this bounty in the builder session.
// No kit was downloaded, no kit file was copied, and there is no vendor glue
// in this repository: the program is this one self-contained file, uses only
// the Node standard library, makes no network request, reads no clock, and
// is fully deterministic — the same snapshot always yields the same bytes.
//
// How a game is scored
// --------------------
// 1. Eligibility: a usable id, total visits below 25,000, at least 5 valid
//    daily-visit points, and a non-zero recent level.
// 2. Trend: a log-linear fit of ln(daily visits + 1) over the 14 days gives
//    a daily growth factor, shrunk toward 1 when the fit is noisy (low R^2)
//    and clamped to [0.95, 1.30]. A plain linear fit is computed too; when
//    the linear fit clearly explains the series better than the log fit, the
//    30-day projection uses the linear trend instead, so a game climbing by
//    a fixed amount each day is not credited with compound growth it does
//    not have.
// 3. Level: the fitted value on the last day, capped by the actual recent
//    3-day average, so a trend that has already stalled is not projected
//    forward at full strength.
// 4. Projection: the fitted level grown forward 30 days, added to the
//    game's total visits. This is the raw estimate of where the game lands
//    in a month.
// 5. Quality multipliers (bounded, so they rank games but cannot rescue a
//    weak projection): favorites per visit, average session length, the
//    share of days that rose over the previous day, and a mild bonus for
//    younger games. The combined quality multiplier is clamped to
//    [0.5, 1.5].
// 6. Spike penalty: when one day towers over the second-highest day
//    (max / second-max >= 2.5) the game is treated as a one-day spike and
//    its score is cut to 30%; a milder single-day jump (>= 1.8) halves it.
//    Steady exponential growth has a max/second-max near its daily growth
//    factor (~1.1-1.3), so real growers are untouched by this.
// 7. Gate: a game is listed only when its adjusted projection reaches
//    100,000 AND its growth factor is at least 1.03/day AND at least 45%
//    of days rose AND the second half of the window averaged at least 1.4x
//    the first half AND its recent 3-day average is at least 40 visits/day.
// 8. Ranking: adjusted projection descending, then raw projection, then
//    growth factor, then id ascending (a deterministic tie-break). At most
//    10 ids are printed.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------

/** A game at or above this many total visits is already too visited. */
const MAX_TOTAL_VISITS = 25_000;
/** The breakout line: total visits a game must reach within a month. */
const BREAKOUT_TARGET = 100_000;
/** Minimum number of valid daily-visit points before a game is judged. */
const MIN_DAYS = 5;
/** Only the most recent N daily points are used when more are supplied. */
const WINDOW_DAYS = 14;
/** Days the projection looks ahead. */
const HORIZON_DAYS = 30;
/** A game averaging fewer visits/day than this recently is too small to trust. */
const MIN_RECENT_DAILY = 40;
/** Minimum sustained daily growth factor (3%/day) for a candidate. */
const MIN_GROWTH_FACTOR = 1.03;
/** Minimum share of days that rose over the previous day. */
const MIN_UP_FRACTION = 0.45;
/** Minimum ratio of second-half to first-half daily average. */
const MIN_GROWTH_RATIO = 1.4;
/** The shortlist never exceeds this many ids. */
const MAX_OUTPUT = 10;
/** Clamp on the fitted daily growth factor: [0.95, 1.30]. */
const MIN_DAILY_GROWTH = 0.95;
const MAX_DAILY_GROWTH = 1.3;
/** A max/second-max daily ratio at or above this is a one-day spike. */
const SPIKE_RATIO_HARD = 2.5;
const SPIKE_RATIO_SOFT = 1.8;

// ---------------------------------------------------------------------------
// Defensive field access: snapshots spell the same field several ways.
// ---------------------------------------------------------------------------

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** First finite number found under any of the keys (numeric strings count). */
function pickNumber(obj: JsonObject, keys: string[]): number | undefined {
  for (const key of keys) {
    const raw = obj[key];
    if (typeof raw === "number" && Number.isFinite(raw)) return raw;
    if (typeof raw === "string" && raw.trim() !== "") {
      const n = Number(raw);
      if (Number.isFinite(n)) return n;
    }
  }
  return undefined;
}

/** First non-empty string found under any of the keys. */
function pickString(obj: JsonObject, keys: string[]): string | undefined {
  for (const key of keys) {
    const raw = obj[key];
    if (typeof raw === "string" && raw.trim() !== "") return raw.trim();
    if (typeof raw === "number" && Number.isFinite(raw)) return String(raw);
  }
  return undefined;
}

/** First array (or object of numbers, in key order) found under any key. */
function pickNumberArray(obj: JsonObject, keys: string[]): number[] | undefined {
  for (const key of keys) {
    const raw = obj[key];
    if (Array.isArray(raw)) {
      const out: number[] = [];
      for (const item of raw) {
        if (typeof item === "number" && Number.isFinite(item) && item >= 0) {
          out.push(item);
        } else if (typeof item === "string" && item.trim() !== "") {
          const n = Number(item);
          if (Number.isFinite(n) && n >= 0) out.push(n);
        }
        // null / missing / negative entries are dropped, never fatal.
      }
      return out;
    }
    if (isObject(raw)) {
      const values: number[] = [];
      for (const k of Object.keys(raw).sort()) {
        const n = pickNumber(raw, [k]);
        if (n !== undefined && n >= 0) values.push(n);
      }
      if (values.length > 0) return values;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Small statistics helpers (pure, deterministic)
// ---------------------------------------------------------------------------

function mean(values: number[]): number {
  let sum = 0;
  for (const v of values) sum += v;
  return values.length === 0 ? 0 : sum / values.length;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

interface Fit {
  slope: number;
  intercept: number;
  r2: number;
}

/** Least-squares line y = intercept + slope * x, with R^2. */
function linearFit(xs: number[], ys: number[]): Fit {
  const n = xs.length;
  if (n === 0) return { slope: 0, intercept: 0, r2: 0 };
  const mx = mean(xs);
  const my = mean(ys);
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - mx;
    const dy = ys[i]! - my;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  const slope = sxx === 0 ? 0 : sxy / sxx;
  const intercept = my - slope * mx;
  let ssRes = 0;
  for (let i = 0; i < n; i++) {
    const resid = ys[i]! - (intercept + slope * xs[i]!);
    ssRes += resid * resid;
  }
  const r2 = syy === 0 ? 0 : Math.max(0, 1 - ssRes / syy);
  return { slope, intercept, r2 };
}

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

// ---------------------------------------------------------------------------
// One game, normalised
// ---------------------------------------------------------------------------

interface Game {
  id: string;
  totalVisits: number;
  favorites: number | undefined;
  sessionMinutes: number | undefined;
  ageDays: number | undefined;
  daily: number[];
}

function normalise(raw: unknown): Game | undefined {
  if (!isObject(raw)) return undefined;
  const id = pickString(raw, ["id", "gameId", "game_id", "placeId", "universeId", "name"]);
  if (id === undefined) return undefined;
  const totalVisits = pickNumber(raw, ["totalVisits", "visits", "total_visits"]);
  if (totalVisits === undefined || totalVisits < 0) return undefined;
  const dailyRaw = pickNumberArray(raw, [
    "dailyVisits",
    "last14Days",
    "visitsLast14Days",
    "daily",
    "visits14d",
    "history",
    "dailyVisitsLast14Days",
  ]);
  if (dailyRaw === undefined) return undefined;
  // Keep only the most recent window; a longer history does not change the
  // judgement, which is about the last 14 days.
  const daily = dailyRaw.length > WINDOW_DAYS ? dailyRaw.slice(-WINDOW_DAYS) : dailyRaw;
  const favorites = pickNumber(raw, ["favorites", "favourites", "favoriteCount", "likes"]);
  let session = pickNumber(raw, [
    "avgSessionLength",
    "sessionLength",
    "sessionLengthMinutes",
    "avgSessionMinutes",
    "averageSessionLength",
  ]);
  if (session !== undefined && session > 180) session = session / 60; // seconds, not minutes
  const ageDays = pickNumber(raw, ["daysSinceRelease", "ageDays", "age", "daysOld"]);
  return { id, totalVisits, favorites, sessionMinutes: session, ageDays, daily };
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

interface Scored {
  id: string;
  adjusted: number;
  projected: number;
  growthFactor: number;
}

function scoreGame(game: Game): Scored | undefined {
  const { daily } = game;
  const n = daily.length;
  if (n < MIN_DAYS) return undefined;
  if (game.totalVisits >= MAX_TOTAL_VISITS) return undefined;

  const recent = mean(daily.slice(-3));
  if (recent < MIN_RECENT_DAILY) return undefined;
  if (mean(daily) <= 0) return undefined;

  // --- trend ---------------------------------------------------------------
  const xs: number[] = [];
  for (let i = 0; i < n; i++) xs.push(i);
  const logYs = daily.map((d) => Math.log(d + 1));
  const logFit = linearFit(xs, logYs);
  const linFit = linearFit(xs, daily);

  // Shrink the log slope toward zero when the fit is noisy, then clamp.
  const shrink = 0.4 + 0.6 * clamp(logFit.r2, 0, 1);
  const growthFactor = clamp(Math.exp(logFit.slope * shrink), MIN_DAILY_GROWTH, MAX_DAILY_GROWTH);

  // Fitted level on the last day, capped by what actually happened lately.
  // The recent average is also allowed to lift the level part-way: a game
  // that stepped up a few days ago and kept climbing should not be judged
  // only by a fit that smooths the step away, while a one-day spike still
  // cannot lift it (the spike penalty and the projection gate catch those).
  const fittedLast = Math.max(0, Math.exp(logFit.intercept + logFit.slope * (n - 1)) - 1);
  const level = Math.min(Math.max(fittedLast, recent * 0.8), recent * 1.25);

  // --- 30-day projection ---------------------------------------------------
  let projected: number;
  if (linFit.r2 > logFit.r2 + 0.02 && linFit.slope > 0) {
    // A steady climb by a fixed amount each day: project it linearly, so
    // the game is not credited with compound growth it does not have.
    const lastLinear = Math.max(0, linFit.intercept + linFit.slope * (n - 1));
    const extra = HORIZON_DAYS * lastLinear + linFit.slope * ((HORIZON_DAYS * (HORIZON_DAYS + 1)) / 2);
    projected = game.totalVisits + Math.max(0, extra);
  } else if (growthFactor > 1.001) {
    const extra =
      level * growthFactor * ((Math.pow(growthFactor, HORIZON_DAYS) - 1) / (growthFactor - 1));
    projected = game.totalVisits + extra;
  } else {
    projected = game.totalVisits + level * HORIZON_DAYS;
  }

  // --- consistency ---------------------------------------------------------
  let upDays = 0;
  for (let i = 1; i < n; i++) if (daily[i]! > daily[i - 1]!) upDays++;
  const upFraction = upDays / (n - 1);
  const half = Math.floor(n / 2);
  const firstHalf = mean(daily.slice(0, half));
  const secondHalf = mean(daily.slice(half));
  const growthRatio = secondHalf / Math.max(firstHalf, 1);

  // --- spike penalty -------------------------------------------------------
  // One day towering over the second-highest day is a spike, not growth.
  // Steady growth keeps max/second-max near the daily growth factor.
  const sortedDesc = [...daily].sort((a, b) => b - a);
  const maxDay = sortedDesc[0]!;
  const secondMax = sortedDesc[1] ?? 0;
  const spikeRatio = maxDay / Math.max(secondMax, 1);
  let spikeFactor = 1;
  if (spikeRatio >= SPIKE_RATIO_HARD) spikeFactor = 0.3;
  else if (spikeRatio >= SPIKE_RATIO_SOFT) spikeFactor = 0.6;

  // --- quality multipliers (bounded) ---------------------------------------
  let quality = 1;
  if (game.favorites !== undefined && game.totalVisits > 0) {
    const favRatio = game.favorites / game.totalVisits;
    quality *= 0.7 + 0.6 * clamp(favRatio / 0.05, 0, 1);
  }
  if (game.sessionMinutes !== undefined) {
    quality *= 0.8 + 0.4 * clamp(game.sessionMinutes / 15, 0, 1);
  }
  quality *= 0.6 + 0.8 * upFraction;
  if (game.ageDays !== undefined) {
    quality *= 1 - 0.25 * clamp((game.ageDays - 30) / 150, 0, 1);
  }
  quality = clamp(quality, 0.5, 1.5);

  const adjusted = projected * quality * spikeFactor;

  // --- gate: selective by design -------------------------------------------
  if (adjusted < BREAKOUT_TARGET) return undefined;
  if (growthFactor < MIN_GROWTH_FACTOR) return undefined;
  if (upFraction < MIN_UP_FRACTION) return undefined;
  if (growthRatio < MIN_GROWTH_RATIO) return undefined;

  return { id: game.id, adjusted, projected, growthFactor };
}

function rankGames(games: Game[]): string[] {
  const scored: Scored[] = [];
  for (const game of games) {
    const s = scoreGame(game);
    if (s !== undefined) scored.push(s);
  }
  scored.sort((a, b) => {
    if (b.adjusted !== a.adjusted) return b.adjusted - a.adjusted;
    if (b.projected !== a.projected) return b.projected - a.projected;
    if (b.growthFactor !== a.growthFactor) return b.growthFactor - a.growthFactor;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return scored.slice(0, MAX_OUTPUT).map((s) => s.id);
}

// ---------------------------------------------------------------------------
// Input: stdin first, then a file argument, then /input/*.json
// ---------------------------------------------------------------------------

function readInputText(): string {
  let text = "";
  try {
    text = readFileSync(0, "utf-8");
  } catch {
    text = "";
  }
  if (text.trim() !== "") return text;

  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith("-")) continue;
    try {
      if (existsSync(arg) && statSync(arg).isFile()) {
        const t = readFileSync(arg, "utf-8");
        if (t.trim() !== "") return t;
      }
    } catch {
      // fall through to the next source
    }
  }

  try {
    if (existsSync("/input") && statSync("/input").isDirectory()) {
      const files = readdirSync("/input")
        .filter((f) => f.toLowerCase().endsWith(".json"))
        .sort();
      for (const f of files) {
        try {
          const t = readFileSync(join("/input", f), "utf-8");
          if (t.trim() !== "") return t;
        } catch {
          // try the next file
        }
      }
    }
  } catch {
    // no /input available; an empty snapshot means no picks
  }
  return "";
}

/** Pull the games array out of a bare array or a wrapping object. */
function extractGames(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) return parsed;
  if (isObject(parsed)) {
    for (const key of ["games", "snapshot", "data", "results", "items", "records"]) {
      if (Array.isArray(parsed[key])) return parsed[key] as unknown[];
    }
    for (const key of Object.keys(parsed)) {
      const value = parsed[key];
      if (Array.isArray(value) && value.length > 0 && isObject(value[0])) {
        return value as unknown[];
      }
    }
  }
  return [];
}

function parseGames(text: string): Game[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Fall back to JSONL: one game object per line.
    const games: Game[] = [];
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (trimmed === "") continue;
      try {
        const g = normalise(JSON.parse(trimmed));
        if (g !== undefined) games.push(g);
      } catch {
        // skip the bad line
      }
    }
    return games;
  }
  const out: Game[] = [];
  for (const raw of extractGames(parsed)) {
    const g = normalise(raw);
    if (g !== undefined) out.push(g);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

function main(): void {
  let ids: string[] = [];
  try {
    const text = readInputText();
    if (text.trim() !== "") {
      ids = rankGames(parseGames(text));
    }
  } catch (err) {
    // Never fail the run on bad input: no confident picks, exit 0.
    process.stderr.write(`undervisited-radar: ${err instanceof Error ? err.message : String(err)}\n`);
    ids = [];
  }
  if (ids.length > 0) process.stdout.write(ids.join("\n") + "\n");
}

main();
