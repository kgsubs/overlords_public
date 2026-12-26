# BEHOLD YOUR OVERLORDS

See how much of each AI subscription you’ve used, how much you’ll likely use by reset, and whether a cheaper plan would cover you. The three configured subscriptions total **$400/month**. [Open the dashboard](https://overlords.jakkred.dev/)

![Desktop dashboard with weekly usage, forecasts, and cheaper-plan markers](docs/screenshots/desktop-dark.png)

<details>
<summary>Mobile screenshot</summary>

![The same five weekly allowances on a phone](docs/screenshots/mobile-dark.png)

</details>

Both screenshots show the December 25, 2026 readings at 11:10 p.m. EST.

## What the cards show

| Subscription | Weekly readings | Cheaper plans on the same scale |
| --- | --- | --- |
| Google AI Ultra · $100/mo | Gemini and Claude/GPT have separate rows. | AI Pro ($20/mo) has a marker at 20% on both rows. |
| Claude Ultra · $200/mo | All models and Fable have separate rows. | For all models, Pro ($20/mo) is at 10% and Max 5x ($100/mo) is at 50%. Max also has a 50% marker for Fable. Pro would need paid credits for Fable. |
| ChatGPT Pro 100 · $100/mo | One weekly limit. | The Plus ($20/mo) marker uses an **assumed** weekly limit of 15% of Pro 100. |

Each bar spans 0–100% of the allowance you pay for. The **solid fill** is how much you’ve used. The **stripes** show where you’d finish at your current pace. If the solid fill reaches a cheaper plan’s marker, you’d already have used up that plan’s allowance. If only the stripes cross it, you’d likely run out before reset. The marker and its sentence turn orange when you’d hit the limit and green when you’d stay under it.

Each row shows the percentage left and, when available, a countdown and reset time in Eastern Time. **Last updated** in the header is the newest reading among the visible rows. An individual row can still be stale. Each card’s footer lists renewal first, followed by any reported held resets, extra usage, or credit balance. The page footer has the check interval, Log out, and light/dark controls.

## How the predictions work

A weekly forecast uses the fraction of the seven-day window that had elapsed **when the reading was taken**. Using 14% halfway through the week projects to 28% at reset. The dashboard waits until at least 5% of the window has passed and requires a current reading and reset time. It rounds the displayed forecast down and compares plans using the unrounded value.

The short comparisons under each bar describe the **current window**. A separate recommendation uses **recorded history**. It requires at least two completed weeks with readings on seven distinct days for every tracked weekly allowance. The cheaper plan must have room for the recorded peaks with 20% of its allowance to spare.

Google’s five-hour windows are collected in the background. A Google downgrade recommendation also requires readings for both five-hour allowances on each of the last 14 days. Claude and ChatGPT comparisons cover weekly usage only.

## Where the readings come from

The browser checks the server every minute. The server runs each collector at startup and then at its own interval, five minutes by default. The collectors use existing local sign-ins to read account limits.

| Provider | Source |
| --- | --- |
| Google | Antigravity CLI, `agy usage --json` |
| Claude | Claude’s account usage endpoint using the Claude Code sign-in. Near expiry, the collector can run Claude Code’s local `/usage` command to renew that sign-in. |
| OpenAI | Codex app-server, `account/rateLimits/read`, selecting the weekly window |

The authenticated `/api/usage` endpoint serves current readings and forecasts. `/api/history` serves up to 14 days of daily summaries, eight weeks of cycle summaries, and plan recommendations. By default, `~/.local/state/overlords/` holds the latest readings and seven days of sampled history in `state.json`, plus roughly 90 days of daily summaries and up to 12 cycles per weekly allowance in `ledger.json`.

## Run locally

Use Node.js 20 or newer and sign in to the provider CLIs you want to track under the same OS user that runs the server. The server uses Node’s built-in modules and the dashboard uses vanilla HTML, CSS, and JavaScript.

```sh
git clone https://github.com/kgsubs/overlords_public.git overlords
cd overlords
node bin/set-password.mjs
npm start
```

Set the password in an interactive terminal. Its scrypt hash is stored in `~/.config/overlords/password.json` by default. Open [the local dashboard](http://127.0.0.1:8310).

## Configure and deploy

Edit [the provider configuration](src/config.mjs) to change plan names, monthly prices, renewal dates, allowance rows, or comparison thresholds. The same file defines the default bind address, storage paths, and collector intervals.

For an HTTPS reverse proxy, keep the app bound to loopback and set `PUBLIC_ORIGIN` to the browser-facing origin. For example, from the repository root with PM2 installed:

```sh
env PUBLIC_ORIGIN=https://your-domain.example pm2 start server.mjs --name overlords
```

For proxy-managed SSO, set `SSO_ALLOWED_EMAIL` to the allowed account and configure the trusted proxy to replace the incoming `X-Auth-Request-Email` header with the authenticated email. The current hosted dashboard uses `overlords.jakkred.dev`. The [checked-in nginx installer](deploy/enable.fish) targets the older `overlords.keigowda.com` domain.

## Tests

```sh
npm test
node --test tests/dashboard.test.mjs
env PUBLIC_ORIGIN=https://overlords.keigowda.com node --test tests/integration.test.mjs
```

The integration suite starts a local server with test collectors. Its login and logout requests use the older domain as a fixed test origin.
