# <img src="docs/robot-on-throne.png" width="48" height="48" align="absmiddle" alt=""> BEHOLD YOUR OVERLORDS

Overlords is a self-hosted usage dashboard for Google Antigravity, Claude Code, and ChatGPT Codex. See how much you’ve used this week, your last 24-hour burn, your highest recorded week, and whether a cheaper plan would cover the same workload.

[Set up your dashboard](#run-locally)

![Desktop dashboard with weekly usage, highest-week peaks, and cheaper-plan markers](docs/screenshots/desktop-dark.png)

![The same five weekly allowances on a phone](docs/screenshots/mobile-dark.png)

## Read the bars

- **Solid bar** shows actual usage so far this week.
- **Blue triangle** above the bar shows your highest recorded week.
- **Thin white vertical bar** shows where the next cheaper plan runs out on the same 0 to 100% scale (Google AI Pro at 20% `est.`, Claude Max 5x at 25%, ChatGPT Plus at 15% `est.`).

Under each bar, Overlords states whether that cheaper plan would have maxed out by now, would max out at your current pace (shown after 24 hours into the week), or looks fine. Overlords checks usage every five minutes by default. Google's 5-hour burst limits stay hidden unless they hit 50%+. Once two full weeks are recorded, Overlords recommends a cheaper plan only if your highest week stayed under 80% of that plan's capacity.

## Run locally

You need Node.js 20 or newer. On the machine that will run Overlords, sign in to the tools you use, `agy`, `claude`, or `codex`.

```sh
git clone https://github.com/kgsubs/overlords_public.git overlords
cd overlords
node bin/set-password.mjs
```

Edit `PROVIDERS` to match what you pay, when you renew, and which cheaper plans you want to compare. A `max_pct` of 20 means the cheaper plan would cover one fifth of your current allowance. Google AI Pro (20%) and ChatGPT Plus (15%) are marked as estimates. [Plan settings](src/config.mjs)

Run `npm start`. Open [your local dashboard](http://127.0.0.1:8310) and sign in with the password you set.

## Use your own domain

Point an HTTPS reverse proxy at `127.0.0.1:8310`. Set `PUBLIC_ORIGIN` to your dashboard’s public URL when you start the server.

```sh
env PUBLIC_ORIGIN=https://your-domain.example npm start
```

If your proxy handles sign-in, set `SSO_ALLOWED_EMAIL` to your email. Have the proxy overwrite `X-Auth-Request-Email` with the email it verified.

## Tests

```sh
npm test
node --test tests/dashboard.test.mjs
env PUBLIC_ORIGIN=https://overlords.keigowda.com node --test tests/integration.test.mjs
```

The last command uses the domain built into the test.
