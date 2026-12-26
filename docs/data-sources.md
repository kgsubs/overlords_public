# Data sources for the allowances

This page says where each number on the dashboard comes from, how it was checked, and what happens when a reading fails.
All times are New York time (EST). Checks were run on Nov 2, 2026.

## 1. Claude: Current week (all models)

1. Method: the collector asks Claude's account usage service, the same one Claude Code's /usage screen asks.
2. Sign-in: it borrows the sign-in token Claude Code already keeps on this machine. It never renews or writes that token itself.
3. Evidence: in Claude Code 2.1.316, the /usage line "Current week (all models)" is drawn from the "seven_day" part of that answer.
4. Check, collector: 23% used, resets Nov 5 at 10:00:00 AM. Read at 2:26:54 AM.
5. Check, Claude Code screen: 23% used, resets Nov 5 at 9:59 AM. Captured at 2:26:51 AM.
6. Result: match. The reset stamp moves by under one second between reads (9:59:59.5 then 10:00:00.3), so it is the same reset.
7. How it updates: live. Each read gets the account's current figure from Anthropic.
8. Condition: the borrowed token lasts 8 hours. Terminal Claude Code renews it whenever it is used.
9. The Claude desktop app signs in on its own and never renews that file. On Dec 13, 2026 the token ran out at 3:24 PM and readings stopped.
10. Fix, Dec 14, 2026: when the token is within 5 minutes of running out, the collector runs Claude Code's own local /usage command once ("claude -p /usage", in its own folder, with no MCP servers). Claude Code then renews its token the normal way, and the collector reads again.
11. That command makes no model call: Claude Code reports 0 tokens and $0 for it. It runs about 3 times a day.
12. The renewal itself lasts until a fixed end date (Jan 9, 2027 at the time of writing). From 7 days before it, the page footer says to run "claude auth login" once in a terminal. After it, the collector fails with that same instruction.
13. Recommended interval: every 5 minutes. Claude Code itself treats this service as rate limited, so faster polling buys nothing.

## 2. Claude: Current week (Fable)

1. Method: the same single request as section 1. No extra call.
2. Evidence: in Claude Code 2.1.316, the /usage line "Current week (Fable)" is drawn from the "limits" list.
3. It uses the entry marked "weekly_scoped" whose model name is "Fable", and reads its "percent" and "resets_at".
4. The collector picks that entry by its kind and model name, never by position, and never from the all-models figure.
5. Check, collector: 7% used, resets Nov 5 at 10:00:00 AM. Read at 2:26:54 AM.
6. Check, Claude Code screen: 7% used, resets Nov 5 at 9:59 AM. Captured at 2:26:51 AM.
7. Result: match, checked on its own.
8. How it updates, condition and interval: as in section 1.
9. If the account answer has no Fable entry, this metric is listed as unavailable with that reason. Nothing is guessed.

## 3. Codex: Weekly limit

1. Method: the collector starts the installed Codex program in its quiet server mode and asks it for the account's rate limits.
2. Codex then asks ChatGPT's servers for the current figures. No prompt is sent.
3. The weekly window is picked by its length, 10080 minutes (7 days), not by position.
4. On this account Codex reports the weekly window first and no 5-hour window, so picking by position would have been wrong.
5. The source gives no name for the window. The label is "Weekly limit", the same words Codex's /status screen uses.
6. Check, collector reading at 2:23:31 AM: 6% used, resets Nov 8 at 7:01:09 PM.
7. Check, Codex /status screen at 2:24:28 AM: "94% left", resets Nov 8 at 7:01 PM. 94% left is 6% used.
8. Result: match. A later collector run at 2:27:19 AM gave the same 6% and the same reset.
9. How it updates: live. Each read asks ChatGPT's servers.
10. Sign-in: Codex handles its own sign-in, as it does in normal use. The collector never touches the sign-in itself.
11. Recommended interval: every 5 minutes. One read takes about half a second.
12. Each read makes Codex add a few log lines to its own files in the .codex folder, as any Codex run does.

## 4. Antigravity: Gemini and Claude-and-GPT limits

1. Method: the collector runs the installed Antigravity CLI's own quota command, "agy usage --json". No prompt is sent; agy reports 0 tokens for it.
2. Antigravity has two model groups, Gemini models and Claude and GPT models. Each has a weekly limit and a 5-hour limit, so four figures.
3. Each figure is picked by agy's bucket id (gemini-weekly, gemini-5h, 3p-weekly, 3p-5h); if an id changes, by group name and window.
4. agy gives "remaining_fraction"; the collector reports used = 1 minus that, as a percent.
5. A bucket that is full may have no reset time in agy's answer; the page then shows no countdown for it. On Google AI Ultra the Gemini buckets keep a reset time even when full.
6. Check, Dec 14, 2026 at 8:03 AM: agy's text view said Gemini weekly 42% left (resets Dec 18, 9:18 AM), Gemini 5-hour 98% left, Claude and GPT both 100% left. The collector gave the same.
7. Check, Dec 14, 2026 at 4:31 PM, after the move to Google AI Ultra: all four figures 100% left; Gemini weekly resets Dec 21, 4:30 PM, Gemini 5-hour Dec 14, 9:30 PM; the Claude and GPT buckets give no reset time.
8. Sign-in: agy handles its own sign-in. The collector never touches it.
9. Interval: every 5 minutes. One read takes about 4 seconds and leaves nothing running.
10. Fixed ids: "antigravity.gemini_week", "antigravity.gemini_5h", "antigravity.other_week", "antigravity.other_5h".

## 5. Held limit resets (Claude and ChatGPT)

1. Some plans grant free resets that refill a limit early. The card shows how many are held, by kind, and the soonest use-by date. The page only reads them; using one stays in each app.
2. Claude: the same single request as section 1, with "cedar_ember=1" added. The answer then carries the grants Claude Code's /limit-reset command offers: each with a label, resets left, type and end date.
3. The service lists these grants only when the request names Claude Code ("claude-cli/<version> (external, cli)"); a request naming the desktop app, or anything else, gets none, with reason "surface". The collector names Claude Code with the installed version.
4. Kinds as Claude Code names them: a grant whose label mentions Fable, or that clears the Fable allowance, is a "Fable reset". Otherwise 5-hour, weekly or full.
5. Check, Dec 14, 2026: the answer listed 3 grants, each with 1 reset left, all ending Mar 9, 2027 at 2:59 AM EST. Claude's Settings, Usage screen showed "Fable reset · 3, all expire Mar 9, 2027, 2:59 AM EST". Match.
6. ChatGPT: the same Codex rate-limit answer as section 3 carries "rateLimitResetCredits": each credit with a title, status and end time. Only those with status "available" count.
7. Check, Dec 14, 2026: 1 available, "Full reset", granted Nov 26, use by Dec 26, 2026 at 12:49 AM EST.
8. Antigravity: agy reports no reset credits, so its card shows none. Checked again Dec 14, 2026 on Google AI Ultra with agy 1.5.30: "agy usage" has no reset field and agy has no reset command.
9. In the collector output these are an optional "resets" list: name, count, expires_at. Absent means the source did not say, and the page keeps the last list it had; an empty list means none held.

## 6. What happens when a reading fails

1. Whole-provider failure: the collector exits with an error code and prints one short reason. No secrets, no raw answers.
2. Claude reasons include: token expired and Claude Code could not renew it, sign-in ended (run "claude auth login"), token refused, service rate limiting, service not reachable.
3. Codex reasons include: Codex not found, Codex not signed in, no answer within 20 seconds.
4. Antigravity reasons include: agy not found, agy not signed in, no answer within 30 seconds.
5. One metric missing: the collector still succeeds and lists that metric under "unavailable" with a reason.
6. Every run finishes within 45 seconds. The Codex helper program is always closed before the collector exits.

## 7. Output format the dashboard reads

1. Run "node collectors/claude.mjs", "node collectors/codex.mjs" or "node collectors/antigravity.mjs" as user dev. No arguments.
2. Success prints one line of JSON with: provider, collected_at, method, freshness, freshness_note, metrics, unavailable, and optionally resets (section 5).
3. Each metric has: id, label, used_percent (0 to 100, as the provider gives it), resets_at, observed_at. Times are UTC.
4. Fixed ids: "claude.week_all", "claude.week_fable", "codex.week", and the four Antigravity ids in section 4. Each appears exactly once, in metrics or unavailable.
5. Claude's observed_at is the time stamp on the service's answer. Codex's is the moment Codex returned its answer.

## 7. Other sources looked at

1. Claude Code's status line input also carries a 7-day all-models figure in this version.
2. It has no Fable figure, and using it would mean changing the status line. It is not used.
3. The 5-hour windows are left out by design. Claude showed no current 5-hour figure at check time; Codex reported none.

## 8. Protected files

1. Claude settings and Claude status line script: unchanged (same checksums before and after).
2. Both Claude hooks: unchanged (last modified Oct 16, before this work).
3. Codex config: opening the Codex screen for the check raised a "tip shown" counter in it from 1 to 2.
4. It was put back from the copy taken before the check. Its checksum now matches the original.
5. The collectors themselves do not open the Codex screen and do not change that file.
