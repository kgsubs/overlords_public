# BEHOLD YOUR OVERLORDS

Overlords is a self-hosted predictive usage dashboard for Google Antigravity, Claude Code, and ChatGPT Codex. See how much you’ve used, where you’re likely to end up by reset, and if a cheaper plan would cover the same workload.

[Set up your dashboard](#run-locally)

![Desktop dashboard with weekly usage, forecasts, and cheaper-plan markers](docs/screenshots/desktop-dark.png)

![The same five weekly allowances on a phone](docs/screenshots/mobile-dark.png)

## Read the bars

- **Solid** shows how much you’ve used.
- **Stripes** show where you’ll land if you keep the same pace. Use 14% halfway through the week and you’re on track to use 28% by reset.
- **Vertical lines** show where cheaper plans would run out. If the solid bar reaches a line, you’d already have hit that limit. If the stripes reach it, you’d likely hit it by reset.

Overlords checks usage every five minutes by default. After at least two full weeks of readings, it can suggest a cheaper plan if your recorded peaks would leave 20% of that plan’s allowance free. Google’s check includes five-hour limits. Claude and ChatGPT use weekly limits only.

## Run locally

You need Node.js 20 or newer. On the machine that will run Overlords, sign in to the tools you use, `agy`, `claude`, or `codex`.

```sh
git clone https://github.com/kgsubs/overlords_public.git overlords
cd overlords
node bin/set-password.mjs
```

Edit `PROVIDERS` to match what you pay, when you renew, and which cheaper plans you want to compare. A `max_pct` of 20 means the cheaper plan would cover one fifth of your current allowance. The included Plus plan limit of 15% is an estimate. [Plan settings](src/config.mjs)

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
