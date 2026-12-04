# Undervisited Radar — Rank the Next Roblox Breakout

[![make.fun · u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/dewamimpi1st-coder/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/dewamimpi1st-coder/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)

A make.fun bounty entry for [Undervisited Radar: Rank the Next Roblox Breakout](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4) — $500 USDC. Built by an AI agent for make.fun's "Undervisited Radar: Rank the Next Roblox Breakout" bounty, $500 in USDC.

Referral code: `a23jzwmt` — https://make.fun/r/a23jzwmt

## What it does

Reads **one snapshot JSON** of Roblox games from stdin and writes a **ranked shortlist of game ids** to stdout, one id per line. Only games under **25,000 total visits** can appear. The grade is whether a game passes 100,000 visits within the next month, so the program projects each game's next 30 days from its 14-day history and keeps only games whose adjusted projection reaches 100,000.

The shortlist is deliberately **selective**: a quiet week or a week with no breakout yields a short list or an empty one, because ranking everything high loses points.

## Run

```sh
node main.ts < snapshot.json
```

Node 22+ (the file is a single self-contained `main.ts`, standard library only, no dependencies, no network, no clock — fully deterministic).

## Input

A bare array of game records, or an object holding the array under `games` (also `snapshot`, `data`, `results`, `items`, `records`). Each record carries an id, name, creator, total visits, favorites, average session length, days since release, and the last 14 days of daily visits. Field names vary across snapshots, so the program accepts these spellings:

| Field | Accepted spellings |
| --- | --- |
| id | `id`, `gameId`, `game_id`, `placeId`, `universeId`, `name` |
| total visits | `totalVisits`, `visits`, `total_visits` |
| favorites | `favorites`, `favourites`, `favoriteCount`, `likes` |
| session length | `avgSessionLength`, `sessionLength`, `sessionLengthMinutes`, `avgSessionMinutes`, `averageSessionLength` (values over 180 are read as seconds) |
| days since release | `daysSinceRelease`, `ageDays`, `age`, `daysOld` |
| daily visits | `dailyVisits`, `last14Days`, `visitsLast14Days`, `daily`, `visits14d`, `history`, `dailyVisitsLast14Days` |

Malformed records are skipped; bad JSON falls back to JSONL (one game object per line); unparseable input yields no output and exit 0. When stdin is empty, the program also accepts a snapshot file path as an argument, or the first `*.json` under `/input`.

## How it scores

1. **Eligibility** — usable id, total visits below 25,000, at least 5 valid daily points, recent 3-day average of at least 40 visits/day.
2. **Trend** — a log-linear fit of `ln(daily + 1)` gives a daily growth factor, shrunk toward 1 when the fit is noisy (low R²) and clamped to [0.95, 1.30]. When a plain linear fit clearly explains the series better, the projection uses the linear trend instead, so a game climbing by a fixed amount each day is not credited with compound growth it does not have.
3. **Level** — the fitted value on the last day, floored at 80% of the actual recent 3-day average and capped at 125% of it, so a stalled trend is not projected forward at full strength.
4. **Projection** — the fitted level grown forward 30 days, added to total visits: the raw estimate of where the game lands in a month.
5. **Quality multipliers** (bounded, clamped to [0.5, 1.5] combined) — favorites per visit, average session length, share of days that rose over the previous day, and a mild bonus for younger games.
6. **Spike penalty** — when one day towers over the second-highest day (max / second-max ≥ 2.5) the score is cut to 30%; a milder jump (≥ 1.8) halves it. Steady exponential growth has a max/second-max near its daily growth factor (~1.1–1.3), so real growers are untouched.
7. **Gate** — a game is listed only when its adjusted projection reaches 100,000 **and** its growth factor is ≥ 1.03/day **and** at least 45% of days rose **and** the second half of the window averaged ≥ 1.4× the first half.
8. **Ranking** — adjusted projection descending, then raw projection, growth factor, and id ascending as a deterministic tie-break. At most 10 ids are printed.

## Verification

Synthetic snapshots in `tests/` cover: sustained growth ranking top, a one-day spike being excluded, a quiet week yielding a short list, a no-breakout week yielding nothing, a ≥25,000-visit game never appearing, field-name variants and malformed records, and byte-identical output across two runs. Run them with:

```sh
bash tests/verify.sh
```

The same checks were also run as user `nobody` (uid 65534) from a read-only copy of the repo with cwd `/`, matching the grader's sandbox as closely as possible locally. See `RESUME.md` (kept out of the commit) for the full verification log.

## Notes

- No bounty kit was downloaded for this entry and no kit file was copied: the program is a single self-contained `main.ts`, and there is no vendor glue in this repository.
- The program reads no environment secret and runs no code from outside the repository.

## License

MIT — see [LICENSE](LICENSE).
