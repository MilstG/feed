# US macro feed

HTTP API for the US macro release calendar and each print's actual, consensus, prior, and revised prior.

Releases:

| Time (ET) | Release | Agency |
| --- | --- | --- |
| 8:30am | CPI, jobs, PPI, weekly claims, advance retail sales, PCE, GDP, ECI | BLS, DOL, Census, BEA |
| 10:00am | JOLTS, ISM Manufacturing, ISM Services | BLS, ISM |
| 2:00pm | FOMC decision, and SEP medians at projection meetings | Federal Reserve |

Actuals come from the official sources: BLS Public Data API v2, the BEA API, the Census MARTS API, the DOL weekly claims release, and federalreserve.gov. FRED is the backup when its series covers the release and `FRED_API_KEY` is set. ISM has no API; `src/ism.ts` is the only file that knows the Report On Business page wording.

The service runs without those keys. It serves the seeded history and keeps working, degraded, for any source whose key is missing. Consensus stays null until `TRADING_ECONOMICS_API_KEY` is set or you set it yourself. The feed does not scrape third-party calendars.

## Run locally

```bash
npm install
npm test
export MACRO_API_KEY="$(node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))")"
export MACRO_WEBHOOK_SECRET="$(node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))")"
npm run dev
```

`npm run generate-keys` prints a fresh pair. Paste them into the environment. Do not commit them.

With no `DATABASE_URL`, the process uses a local PGlite database in `.pglite/`. On Railway you add a Postgres service and reference its `DATABASE_URL` from the app. The steps are below.

## Railway

Do these in order. The app service and the Postgres service are two different boxes. Variables, the domain, and the health check all go on the app box.

Use the Hobby plan. On the Free plan Railway sleeps the service after a few minutes without traffic, and a sleeping process misses the 8:30am ET release window. On Hobby, leave **Settings → Deploy → Serverless** off.

### 1. Make the two secrets first

On your own computer, before opening Railway:

```bash
node -e "const c=require('crypto'); console.log('MACRO_API_KEY='+c.randomBytes(32).toString('base64url')); console.log('MACRO_WEBHOOK_SECRET='+c.randomBytes(32).toString('base64url'))"
```

No Node installed:

```bash
echo "MACRO_API_KEY=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')"
echo "MACRO_WEBHOOK_SECRET=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')"
```

Copy both lines into a password manager. You will paste each value once. Do not commit them, and do not put them in GitHub.

### 2. Let Railway see the GitHub repo

1. Open https://railway.com/new.
2. Choose **GitHub Repository**.
3. If `MilstG/feed` is not in the list, click **Configure GitHub**. On GitHub, install the Railway app and grant it `MilstG/feed` (or all repositories). Come back and refresh.
4. Select **MilstG/feed**. Branch **main**.
5. Deploy. The first deploy can finish before the API key exists. Data routes stay locked until step 5.

### 3. Check the app service

Click the app box, the one built from GitHub. Open **Settings**.

- Source: GitHub, `MilstG/feed`, branch `main`.
- Builder: Dockerfile. Leave any custom start command empty. The image already runs `node dist/index.js`.
- Root directory: empty. The Dockerfile is at the repo root.
- Healthcheck path: `/health`. Do not use `/`. A request to `/` without the API key returns 503, and Railway will call the service unhealthy.
- **Settings → Deploy → Serverless:** off.

### 4. Add Postgres and connect it

Railway does not copy `DATABASE_URL` onto the app by itself. If you skip the reference, the app stores data in a file inside the container and loses it on the next deploy.

1. Back on the project canvas, click **+ New**.
2. **Database → PostgreSQL**. Wait until that box is online.
3. Click the **app** box again, not the Postgres box.
4. **Variables → New Variable → Add Reference**.
5. Pick the Postgres service, then `DATABASE_URL`.
6. The app's variable list must now contain `DATABASE_URL` whose value is `${{Postgres.DATABASE_URL}}`. If Railway named the database `Postgres-2`, the reference uses that name. That is fine.
7. Do not paste a copied URL. Do not use `DATABASE_PUBLIC_URL`. Do not enable public networking on the database.

### 5. Paste the secrets on the app

Still on the app's **Variables** tab, add these as plain variables. No quotes and no spaces around the value.

| Name | Value |
| --- | --- |
| `MACRO_API_KEY` | the first secret from step 1 |
| `MACRO_WEBHOOK_SECRET` | the second secret from step 1 |

Do not add `PORT`. Railway sets it.

Optional, same screen, only when you already have the key:

| Name | What it unlocks |
| --- | --- |
| `BLS_API_KEY` | higher BLS quota. Recent prints work without it. |
| `BEA_API_KEY` | live PCE and GDP. Otherwise those stay on the seed. |
| `CENSUS_API_KEY` | live retail sales. Otherwise retail stays on the seed. |
| `FRED_API_KEY` | backup when an official source fails. |
| `TRADING_ECONOMICS_API_KEY` | consensus. Otherwise consensus is null. |

### 6. Wait for the new deploy

Saving variables redeploys the app. If it does not, open the app → **Deployments** → the latest one → **Redeploy**. Wait until that deployment says **Success**.

Open the deploy logs. Two lines mean it is actually up:

```text
macro feed listening on :<port>
database: postgres
```

`database: local file, DATABASE_URL is missing` means step 4 did not land on the app. Delete that variable and add the reference again, then redeploy.

### 7. Give it a public URL

1. App box → **Settings → Networking**.
2. **Generate Domain**.
3. Copy the `https://….up.railway.app` URL. Generate it on the app, not on Postgres.

### 8. Check it

```bash
curl -s https://YOUR-URL.up.railway.app/health
```

`"ok": true` and `"locked": false` means the API key is set. `"locked": true` means `MACRO_API_KEY` is missing on the app, or the redeploy has not finished.

```bash
curl -s -H "X-Api-Key: PASTE_MACRO_API_KEY" https://YOUR-URL.up.railway.app/prints/latest
```

A JSON list of prints is the done state.

| What you see | What to fix |
| --- | --- |
| `{"error":"api_locked"}` | `MACRO_API_KEY` is not on the app service. |
| `{"error":"unauthorized"}` | The header does not match `MACRO_API_KEY`. No quotes, no trailing space. |
| Railway says unhealthy, or the domain returns 502 | Healthcheck path is not `/health`, or the deploy crashed. Read the deploy log. |
| `password authentication failed` or `ECONNREFUSED` | `DATABASE_URL` is not the Postgres reference. |
| Prints disappear after the next deploy | The log said `local file`. Repeat step 4. |
| GitHub repo never appears | GitHub → Settings → Applications → Railway → Repository access → add `MilstG/feed`. |

The process stays up. Each America/New_York morning it refreshes the official calendars and pre-fetches consensus before releases. On a release day it runs concurrent per-release snipers starting 2 seconds before the scheduled ET time—burst-polling every 1 second for the first minute (`BURST_INTERVAL_MS`), then 3s, 15s, and a 6-hour recovery cadence so delayed releases or FOMC statements never wait until the next day. For BLS releases it races the official `.nr0.htm` news release against the timeseries API and FRED backup; for FOMC it hits the deterministic statement and SEP URLs plus the Fed monetary RSS directly in parallel. Every print and FOMC decision is pushed inline (with computed surprises, revisions, statement diffs, and `lag_ms`) to `GET /stream` and to signed webhooks.

## Calls

```bash
BASE="https://YOUR-SERVICE.up.railway.app"
KEY="$MACRO_API_KEY"

curl -s "$BASE/health"

curl -s -H "X-Api-Key: $KEY" "$BASE/calendar"
curl -s -H "X-Api-Key: $KEY" "$BASE/calendar?from=2026-12-14&to=2026-12-18"

curl -s -H "X-Api-Key: $KEY" "$BASE/prints/latest"
curl -s -H "X-Api-Key: $KEY" "$BASE/prints/cpi?limit=6"
curl -s -H "X-Api-Key: $KEY" "$BASE/prints/cpi/2026-11"
curl -s -H "X-Api-Key: $KEY" "$BASE/prints/jobs/2026-11"
curl -s -H "X-Api-Key: $KEY" "$BASE/prints/pce/2026-10"
curl -s -H "X-Api-Key: $KEY" "$BASE/prints/gdp/2026-Q3"
curl -s -H "X-Api-Key: $KEY" "$BASE/fomc/latest"
curl -s -H "X-Api-Key: $KEY" "$BASE/fomc/2026-12-09"
curl -s -H "X-Api-Key: $KEY" "$BASE/fomc/minutes/latest"
curl -s -H "X-Api-Key: $KEY" "$BASE/fed/speeches?limit=10"

curl -N -H "X-Api-Key: $KEY" "$BASE/stream"

curl -s -H "X-Api-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"release":"cpi","period":"2026-12","metrics":{"headline_mm":0.2}}' \
  "$BASE/admin/consensus"

curl -s -H "X-Api-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"date":"2026-12-09","sep":true}' \
  "$BASE/admin/poll/fomc"

curl -s -H "X-Api-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"url":"https://example.com/macro"}' \
  "$BASE/webhooks"

curl -s -H "X-Api-Key: $KEY" "$BASE/webhooks/deliveries?status=failed"
curl -s -H "X-Api-Key: $KEY" -X POST "$BASE/webhooks/deliveries/DELIVERY_ID/replay"
```

Open `https://YOUR-SERVICE.up.railway.app/dashboard` in a browser and paste `MACRO_API_KEY` for a live terminal view (release countdown, surprise table, FOMC statement diff, Fed speeches, and live `/stream` SSE).

Without `TRADING_ECONOMICS_API_KEY`, free public nowcasts from the Cleveland Fed (CPI/PCE) and Atlanta Fed GDPNow (GDP) automatically populate consensus fallbacks. Trading Economics and manual `/admin/consensus` overrides always take precedence.

Webhook deliveries retry with exponential backoff (1s, 4s, 15s), log every attempt to `webhook_deliveries`, and can be replayed via `POST /webhooks/deliveries/:id/replay`. Bodies are the JSON event (including the inline `print`, `fomc`, `fomc_minutes`, or `speech` payload, `headline`, `source`, and `lag_ms`). `X-Macro-Signature` is `sha256=` plus the hex HMAC-SHA256 of the raw body, keyed with `MACRO_WEBHOOK_SECRET`.

The OpenAPI document is `openapi.json` in the repo and `GET /openapi.json` on the server.

## Metrics

- **CPI:** headline and core, m/m (seasonally adjusted) and y/y (not seasonally adjusted).
- **PCE:** headline and core price index m/m and y/y, plus current-dollar personal spending m/m.
- **Jobs:** nonfarm payroll change (thousands), unemployment rate, average hourly earnings m/m and y/y.
- **GDP:** real q/q SAAR, the estimate name (`advance`, `second`, `third`), and core PCE prices q/q SAAR.
- **PPI:** final demand and final demand less foods and energy, m/m and y/y.
- **Claims:** seasonally adjusted initial claims and insured unemployment, in persons. Continuing claims refer to the prior week (`detail.continuing_week`).
- **Retail:** headline, ex-autos, and control group m/m. The control group is retail and food services excluding motor vehicles, building materials, gasoline, and food services.
- **ECI:** civilian total compensation q/q, wages and salaries q/q, total compensation y/y.
- **JOLTS:** job openings, hires, and quits, levels in thousands.
- **ISM:** headline, prices, new orders, and employment for manufacturing and services.
- **FOMC:** target range, change in basis points, vote, dissents, statement URL, and SEP medians by year and longer run when that meeting published projections.

`prior` is the previous period's value at the time the new period was stored. `revised_prior` is set when that later release changes the previous period. Seeded history is the latest vintage, so seeded rows have a prior and a null revised prior.

## What is live before you add keys

| Source | Without a key | With a key |
| --- | --- | --- |
| BLS CPI, jobs, PPI, JOLTS, ECI | Recent window from the public API, plus the seed | Higher quota and a longer window |
| BEA PCE and GDP | Seed from the official news releases | Live NIPA API |
| Census retail sales | Seed from the December 16, 2026 advance release | Live MARTS API |
| DOL claims | Parser is ready; the release PDF is fetched at poll time | Same. FRED `ICSA` / `CCSA` is the backup |
| Federal Reserve | Calendar, statement, and SEP pages | Same |
| ISM | Parser in `src/ism.ts`. The site was down when this was built | Same |
| BLS release calendar | Refreshed from the BLS ICS when the host can reach `www.bls.gov`. If that fetch fails, add the row with `POST /admin/calendar` | Same |
| Consensus | null | Trading Economics `Forecast` field |

`GET /health` reports each of those as `configured`, `degraded`, `needs_key`, `live`, or `off`.
