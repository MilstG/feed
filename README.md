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

With no `DATABASE_URL`, the process uses a local PGlite database in `.pglite/`. On Railway, the Postgres plugin sets `DATABASE_URL`.

## Railway

1. In Railway, create a project and choose **Deploy from GitHub repo**. Select `MilstG/feed` and the `main` branch.
2. Add a **PostgreSQL** database to that project and attach it to the service so `DATABASE_URL` is present on the service. The app reads that variable and refuses to invent a database URL.
3. Railway builds the Dockerfile. The image is Node 22 plus `pdftotext`, which the DOL claims parser needs. The health check is `GET /health`.
4. Generate the two secrets on your machine:

   ```bash
   npm run generate-keys
   ```

5. In the service **Variables** tab, set:

   | Variable | Required | Purpose |
   | --- | --- | --- |
   | `MACRO_API_KEY` | yes | Value from `generate-keys`. Every data route stays locked until this exists. Send it as `X-Api-Key`. |
   | `MACRO_WEBHOOK_SECRET` | yes, for webhooks | Value from `generate-keys`. HMAC key for `X-Macro-Signature`. |
   | `DATABASE_URL` | yes | Injected by the Postgres plugin. |
   | `BLS_API_KEY` | no | [BLS registration](https://data.bls.gov/registrationEngine/). Without it, BLS still answers for the recent window at a low quota. |
   | `BEA_API_KEY` | no | [BEA signup](https://apps.bea.gov/API/signup/). PCE and GDP stay on the seed until this is set. |
   | `CENSUS_API_KEY` | no | [Census key signup](https://api.census.gov/data/key_signup.html). Retail stays on the seed until this is set. |
   | `FRED_API_KEY` | no | [FRED API key](https://fred.stlouisfed.org/docs/api/api_key.html). Used only when the official source fails. |
   | `TRADING_ECONOMICS_API_KEY` | no | Turns on the consensus provider. Otherwise consensus is null. |
   | `PORT` | automatic | Railway sets this. |

6. Deploy. Open **Settings → Networking → Generate Domain**. That hostname is the base URL.
7. `GET /health` should return `{"ok":true,"locked":false,...}` after the API key is set. `locked: true` means `MACRO_API_KEY` is missing.

The process stays up. Each America/New_York morning it refreshes the official calendars. On a release day it polls the matching source every 25 seconds from the scheduled ET time until the new period shows up, for at most 30 minutes, then stores the print and pushes it to `GET /stream` and to signed webhooks.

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

curl -N -H "X-Api-Key: $KEY" "$BASE/stream"

curl -s -H "X-Api-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"release":"cpi","period":"2026-12","metrics":{"headline_mm":0.2}}' \
  "$BASE/admin/consensus"

curl -s -H "X-Api-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"url":"https://example.com/macro"}' \
  "$BASE/webhooks"
```

Webhook bodies are the JSON event. `X-Macro-Signature` is `sha256=` plus the hex HMAC-SHA256 of the raw body, keyed with `MACRO_WEBHOOK_SECRET`.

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
