# Where the numbers come from

This page says where each number on the page comes from, what is shown, and what happens when a reading fails.
Use it to understand or check a reading.

None of the three services documents the answers read here. They are the same answers each provider's own app or CLI reads. If a provider changes them, a figure can go missing until the collector is updated; the page then says so on that card.

## 1. Claude

1. Method: the collector asks Claude's account usage service, the same one Claude Code's /usage screen asks.
2. Sign-in: it borrows the sign-in token Claude Code already keeps on this computer. It never renews or writes that token itself.
3. Token location: ~/.claude/.credentials.json. On a Mac it tries that file first, then the Keychain item "Claude Code-credentials".
4. Weekly, all models: from the "seven_day" part of the answer (id claude.week_all). Shown as "All models".
5. Weekly per-model limits: every entry in "limits" of kind "weekly_scoped" is shown, named by its model (id claude.model.NAME).
6. Entries are picked by kind and name, never by position. A limit your Claude plan does not have is not shown.
7. Updates: live. Each read gets the account's current figure.
8. The borrowed token lasts about 8 hours, and Claude Code renews it whenever it runs. If you only use Claude through the desktop app, nothing renews it: the desktop app signs in on its own.
9. So when the token is within 5 minutes of running out, the collector runs Claude Code's own local /usage command once ("claude -p /usage", in its own folder under the state folder, with no MCP servers). Claude Code renews its token the normal way, and the collector reads again.
10. That command makes no model call: Claude Code reports 0 tokens and $0 for it. It runs about 3 times a day.
11. The sign-in itself ends on a fixed date. From 7 days before it, the page footer says to run "claude auth login" once in a terminal. After it, the collector fails with that same instruction.
12. Interval: every 5 minutes. The service is rate limited; faster polling gets refused for several minutes, and the refusal also hits Claude Code's own /usage screen.

## 2. Codex

1. Method: the collector starts the installed Codex program in its quiet server mode and asks it for the account's rate limits.
2. Codex then asks ChatGPT's servers for the current figures. No prompt is sent.
3. For each limit your ChatGPT/Codex plan reports, the weekly window is shown, picked by its length (10080 minutes), not by position.
4. The main Codex limit has id codex.week and the label "Weekly limit". Any other limit has id codex.LIMITID.week.
5. Codex handles its own sign-in. The collector never touches it.
6. Interval: every 5 minutes. One read takes about half a second.
7. Each read makes Codex add a few log lines to its own files, as any Codex run does.

## 3. Google Antigravity

1. Method: the collector runs the Antigravity CLI's own quota command, "agy usage --json". No prompt is sent; agy reports 0 tokens for it.
2. Antigravity has two model groups, Gemini models and Claude and GPT models. Each has a weekly limit and a 5-hour limit, so four figures.
3. Each figure is picked by agy's bucket id (gemini-weekly, gemini-5h, 3p-weekly, 3p-5h); if an id changes, by group name and window.
4. agy gives the share remaining; the page shows it as percent left.
5. A bucket that is full has no reset time in agy's answer, so the page shows no countdown for it.
6. Ids: antigravity.gemini_week, antigravity.gemini_5h, antigravity.other_week, antigravity.other_5h.
7. agy handles its own sign-in. The collector never touches it.
8. Interval: every 5 minutes. One read takes about 4 seconds and leaves nothing running.

## 4. Held limit resets (Claude and Codex)

1. Some plans grant free resets that refill a limit early. The card shows how many are held, by kind, and the soonest use-by date. The page only reads them; using one stays in each provider's own app.
2. Claude: the same single request as section 1, with "cedar_ember=1" added. The answer then carries the grants Claude Code's /limit-reset command offers: each with a label, resets left, type and end date.
3. The service lists these grants only when the request names Claude Code ("claude-cli/VERSION (external, cli)"); any other name gets none. The collector names Claude Code with the installed version. Reading the list spends nothing.
4. Kinds as Claude Code names them: a grant whose label mentions Fable, or that clears the Fable allowance, is a "Fable reset". Otherwise 5-hour, weekly or full.
5. Codex: the same rate-limit answer as section 2 carries "rateLimitResetCredits": each credit with a title, status and end time. Only those with status "available" count.
6. Antigravity: agy reports no reset credits, so its card shows none.

## 5. Where the programs are found

1. claude, codex and agy: the CLAUDE_BIN, CODEX_BIN or AGY_BIN setting if set; else your PATH; else ~/.local/bin, /usr/local/bin, /opt/homebrew/bin and /usr/bin.
2. The installer adds the folders it finds them in to the service's PATH.

## 6. When a reading fails

1. Whole-provider failure: the collector exits with an error and prints one short reason. No secrets, no raw answers.
2. Claude reasons include: token expired and Claude Code could not renew it, sign-in ended (run "claude auth login"), token refused, service rate limiting, service not reachable.
3. Codex reasons include: Codex not found, Codex not signed in, no answer within 20 seconds.
4. Antigravity reasons include: agy not found, agy not signed in, no answer within 30 seconds.
5. The page shows the reason on that provider's card, and keeps the last good readings marked "Stale".
6. One figure missing: the collector still succeeds and lists it as unavailable with a reason.
7. Every run finishes within 45 seconds. The Codex helper program is always closed before the collector exits.

## 7. What a collector prints

1. Run "node collectors/claude.mjs", "node collectors/codex.mjs" or "node collectors/antigravity.mjs" with no arguments.
2. Success prints one line of JSON with: provider, collected_at, method, freshness, freshness_note, metrics, unavailable, and optionally resets.
3. Each metric has: id, label, used_percent (0 to 100), resets_at, observed_at. Times are UTC.
4. Ids start with the provider name and a dot, use only lowercase letters, digits, dots, dashes and underscores, and appear once each.
5. resets, when present, lists held resets: name, count, expires_at. Absent means the source did not say, and the page keeps the last list it had; an empty list means none held.
6. The page shows whatever ids a collector prints, in the order printed.
7. Times on the page are shown in the browser's own time zone (tooltips and notes in the computer's).
