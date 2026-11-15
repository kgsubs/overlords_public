# Where the numbers come from

This page says where each number on the page comes from, what is shown, and what happens when a reading fails.
Use it to understand or check a reading.

## 1. Claude

1. Method: the collector asks Claude's account usage service, the same one Claude Code's /usage screen asks.
2. Sign-in: it borrows the sign-in token Claude Code already keeps on this computer. It never renews that token.
3. Token location: ~/.claude/.credentials.json. On a Mac it tries that file first, then the Keychain item "Claude Code-credentials".
4. Weekly, all models: from the "seven_day" part of the answer (id claude.week_all). Shown as "All models".
5. Weekly per-model limits: every entry in "limits" of kind "weekly_scoped" is shown, named by its model (id claude.model.NAME).
6. Entries are picked by kind and name, never by position. A limit your Claude plan does not have is not shown.
7. Updates: live. Each read gets the account's current figure.
8. The borrowed token lasts about 8 hours. Claude Code renews it whenever it is used. If Claude Code is unused for that long, readings pause until it runs again.
9. Interval: every 5 minutes. Faster polling buys nothing.

## 2. Codex

1. Method: the collector starts the installed Codex program in its quiet server mode and asks it for the account's rate limits.
2. Codex then asks ChatGPT's servers for the current figures. No prompt is sent.
3. For each limit your ChatGPT/Codex plan reports, the weekly window is shown, picked by its length (10080 minutes), not by position.
4. The main Codex limit has id codex.week and the label "Weekly limit". Any other limit has id codex.LIMITID.week.
5. Codex handles its own sign-in. The collector never touches it.
6. Where the program is found: your PATH, then ~/.local/bin, /usr/local/bin, /opt/homebrew/bin and /usr/bin.
7. Interval: every 5 minutes. One read takes about half a second.
8. Each read makes Codex add a few log lines to its own files, as any Codex run does.

## 3. When a reading fails

1. Whole-provider failure: the collector exits with an error and prints one short reason. No secrets, no raw answers.
2. Claude reasons include: token expired (renews when Claude Code is next used), token refused, service rate limiting, service not reachable.
3. Codex reasons include: Codex not found, Codex not signed in, no answer within 20 seconds.
4. The page shows the reason on that provider's panel, and keeps the last good readings marked "Stale".
5. One figure missing: the collector still succeeds and lists it as unavailable with a reason.
6. Every run finishes within 45 seconds. The Codex helper program is always closed before the collector exits.

## 4. What a collector prints

1. Run "node collectors/claude.mjs" or "node collectors/codex.mjs" with no arguments.
2. Success prints one line of JSON with: provider, collected_at, method, freshness, freshness_note, metrics, unavailable.
3. Each metric has: id, label, used_percent (0 to 100), resets_at, observed_at. Times are UTC.
4. Ids start with the provider name and a dot, use only lowercase letters, digits, dots, dashes and underscores, and appear once each.
5. The page shows whatever ids a collector prints, in the order printed.
6. Times on the page are shown in the computer's own time zone.
