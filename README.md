# BEHOLD YOUR OVERLORDS

Overlords is a self-hosted dashboard for Google Antigravity, Claude Code, and ChatGPT Codex. See how much of each allowance you’ve used, where you’re likely to end up by reset, and whether a cheaper plan would cover the same workload.

[Set up your dashboard](#run-locally)

![Desktop dashboard with weekly usage, forecasts, and cheaper-plan markers](docs/screenshots/desktop-dark.png)

<details>
<summary>Mobile screenshot</summary>

![The same five weekly allowances on a phone](docs/screenshots/mobile-dark.png)

</details>

The screenshots show one example installation. Your cards use readings from the accounts signed in on your machine.

## What the cards show

Usage and reset times come from the provider. Plan names, monthly prices, renewal dates, and cheaper-plan limits come from your configuration. The monthly total adds up the prices you enter.

| Provider | Weekly allowances shown | Comparison in the bundled configuration |
| --- | --- | --- |
| Google Antigravity | Gemini and Claude/GPT | On the Ultra card, AI Pro is marked at 20% of each allowance. |
| Claude Code | All models and Fable | On the Ultra card, Pro is marked at 10% for all models and Max 5x at 50%. Fable on Pro requires paid credits. |
| ChatGPT Codex | Weekly limit | On the Pro 100 card, Plus is marked at an **estimated** 15% of the weekly allowance. |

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

Install Node.js 20 or newer. Sign in to the provider CLIs you use (`agy`, `claude`, or `codex`) as the OS user that will run Overlords.

1. Clone the repository and set a dashboard password in an interactive terminal.

   ```sh
   git clone https://github.com/kgsubs/overlords_public.git overlords
   cd overlords
   node bin/set-password.mjs
   ```

2. In `PROVIDERS`, set each plan’s `title`, monthly `price`, and `renews` date (`YYYY-MM-DD`) to match your subscription. Check the cheaper plans under `tiers`. For example, `max_pct: 20` means the cheaper plan would cover one fifth of the current allowance. [Provider configuration](src/config.mjs)

3. Run `npm start`, open [your local dashboard](http://127.0.0.1:8310), and sign in with the password you set. A provider without a usable reading will show as unavailable.

## Deploy on your own domain

For an HTTPS reverse proxy, keep the app bound to loopback and set `PUBLIC_ORIGIN` to the browser-facing origin. For example, from the repository root with PM2 installed:

```sh
env PUBLIC_ORIGIN=https://your-domain.example pm2 start server.mjs --name overlords
```

For proxy-managed SSO, set `SSO_ALLOWED_EMAIL` to the allowed account and configure the trusted proxy to replace the incoming `X-Auth-Request-Email` header with the authenticated email. If you reuse the scripts in `deploy/`, adapt their checkout paths and domain to your machine first.

## Tests

```sh
npm test
node --test tests/dashboard.test.mjs
env PUBLIC_ORIGIN=https://overlords.keigowda.com node --test tests/integration.test.mjs
```

The integration suite runs locally with test collectors. The origin in the test command must match its fixture, regardless of the domain you deploy to.
