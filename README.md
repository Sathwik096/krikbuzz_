# Krikbuzz Live

**Live Demo:** https://krikbuzz-live-ly5y.onrender.com/  
**Architecture Guide:** [ARCHITECTURE.md](./ARCHITECTURE.md)

Real-time cricket match centre: live scoreboard, ball-by-ball feed (0-based `0.1` notation), Google-style `4` / `6` / `W` live animations, over predictions, leaderboard, moderated fan chat, Ask the Match (text + voice), wicket notifications, and offline-ready PWA support.
Status: **Production deployed & verified** (auth, live feed/replay, predictions, leaderboard, fan chat, AI features, innings summaries, Redis WebSocket fan-out, animations, PWA, wicket alerts, and voice Q&A).

## Stack
Node 20+, Express, TypeScript, MySQL 8 (`mysql2`), Vitest + Supertest, WebSocket (`ws`), React + Vite.

## Run locally
```bash
docker compose up -d                 # MySQL 8 on :3307; Redis on :6380
cd server
cp .env.example .env                 # set JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
npm install
npm run db:init                      # applies schema.sql (idempotent)
npm run dev                          # API on :3000, simulator starts automatically
```
The admin account is created or updated from `ADMIN_EMAIL` / `ADMIN_PASSWORD` on every boot.
Anyone who signs up through the API is always a `fan`.

## Tests
```bash
cd server
npm test                                                        # unit tests (no DB needed)
TEST_DATABASE_URL=mysql://root:root@127.0.0.1:3307/krikbuzz_test?allowPublicKeyRetrieval=true npm test   # + API tests; use a throwaway DB
```
The contract tests **drop and recreate** the tables in `TEST_DATABASE_URL`. Use a throwaway database.

For the client, run `npm install` in `client`, then `npm run dev` there (Vite proxies the API and WebSocket to port 3000). To serve its production build from Express, run `npm run build:all` in `server` before `npm run dev`.

## API
| Method | Path | Notes |
|---|---|---|
| GET | `/api/health` | `{ "status": "ok" }` |
| GET | `/api/ready` | Checks database connectivity (`200` / `503`) |
| POST | `/api/auth/signup` | `{email,password,name}` → `{token,user}` (201). 409 if the email exists |
| POST | `/api/auth/login` | `{email,password}` → `{token,user}` |
| GET | `/api/auth/me` | Bearer token |
| GET | `/api/matches` | `{ "matches": [...] }` |
| GET | `/api/matches/:id` | match + latest innings summary |
| GET | `/api/matches/:id/scorecard` | latest two innings, batters and bowlers |
| GET | `/api/matches/:id/balls?since=<seq>` | `{ "balls": [...] }`, every ball after `seq`, in order |
| POST | `/api/matches/:id/simulate` | admin only. Optional `{balls: 1..60}` |
| GET | `/api/matches/:id/predictions` | Bearer token. Returns this fan's prediction target and current prediction |
| POST | `/api/matches/:id/predictions` | Bearer token. `{innings,over,bucket}`; target must be the next unstarted over |
| GET | `/api/matches/:id/leaderboard` | Ranked fans by points |
| GET | `/api/matches/:id/chat?limit=50` | Latest chat messages (persisted across restarts unless `CLEAR_CHAT_ON_START=true`) |
| POST | `/api/matches/:id/chat` | Bearer token. `{text}`; 1-500 chars, max 5 messages per 10 seconds |
| POST | `/api/matches/:id/ask` | `{question}`; answers supported scorecard questions from stored match data |
| GET | `/api/matches/:id/summaries?limit=5` | Recent completed-innings summaries and three highlights each |

Chat always uses the local abuse blocklist. Set `GEMINI_API_KEY` in `server/.env` to enable Gemini moderation, AI ball commentary, and AI question classification. `GEMINI_MODEL` defaults to `gemini-helium`. Commentary falls back to a delivery-facts template if the key is missing or the provider fails. Ask-match answers are assembled from the stored scorecard; the model classifies the question but never supplies score values. Without a key, supported questions use local matching. Gemini Free Tier prompts and responses may be used to improve Google's products, and its limits vary by project; avoid sending sensitive user data and check the active limits in AI Studio.

## Multi-instance fan-out and innings summaries
Redis pub/sub carries ball, chat, leaderboard, commentary, and innings-summary events between API instances. Set the same `REDIS_URL` on each instance; local Docker Compose publishes Redis at `127.0.0.1:6380`. If `REDIS_URL` is unset, WebSocket fan-out is local to that one process.

Run `npm run db:init` once after updating to create the `innings_summaries` table. Completed innings are summarized into three highlights, stored in MySQL, returned by the summaries endpoint, and broadcast to connected clients. Gemini is used when configured; scorecard-derived highlights are used otherwise.

When running more than one API instance, only one should run the ball simulator. Keep `SIM_AUTOSTART=true` on that instance and set `SIM_AUTOSTART=false` on replicas. The deployment/load balancer must forward WebSocket upgrades to the API instances.

## Production Deployment
- **Oracle Cloud Always Free / VPS (recommended, no sleep):**
  ```bash
  cp server/.env.example .env.prod   # set MYSQL_ROOT_PASSWORD, MYSQL_PASSWORD, JWT_SECRET, ADMIN_*, SITE_ADDRESS
  docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
  ```
  Runs the multi-stage `Dockerfile`, MySQL 8, and Caddy (automatic HTTPS + WebSocket upgrades on `/ws`).
- **Render Free + TiDB Cloud Starter (no credit card):**
  Deploy using `render.yaml` (`region: singapore`, `SIM_INTERVAL_MS=2500`, `DB_SSL=true`), set `DATABASE_URL`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`. Set `AI_COMMENTARY=false` (default in `render.yaml`) to conserve Gemini free-tier quota, or set `GEMINI_API_KEY` + `AI_COMMENTARY=true` for live LLM commentary, moderation, and question classification.
- **Standalone Docker:** `docker build -t krikbuzz-live .` builds the React client and Node server into a single non-root image that applies `schema.sql` idempotently on startup before executing `node dist/index.js`.

## Data model decisions
- `balls` has `UNIQUE(match_id, seq)`; `seq` only ever increases. The scorecard is always derived from `balls`, never from stored counters.
- Overs count **legal balls only** (wides and no-balls add runs but not balls). Overs print as `4.3`. Run rate = `runs / legalBalls * 6`.
- `over` is **1-based** (over 1 is the first over). `ball` in a ball message is the number of legal balls completed in that over after the delivery (0 to 6).
- The demo match loops forever by incrementing the innings number (1, 2, 3, ...). Nothing is deleted, so a reconnecting client's `seq` stays valid.
- The simulator rebuilds its state from the database on start, so restarts resume with no seq gap.

## Test Logins
- **Fan account:** Sign up directly on the live app (Predictions / Fan chat tab) or via `POST /api/auth/signup` with any email, password (`>= 6` chars), and name. Every signup is assigned the `fan` role.
- **Admin account:** Configured securely via `ADMIN_EMAIL` and `ADMIN_PASSWORD` environment variables (never hardcoded or committed to this public repository). Reviewers can request or use the admin test credentials provided in the submission form, or set their own in `server/.env` when running locally.

## Feature Status
| Requirement | Status | Notes |
|---|---|---|
| **M1** Auth & roles (`fan` / `admin`) | Done | `bcryptjs`, `HS256` JWT, server-side RBAC on `/simulate` |
| **M2** Live feed & derived scorecard | Done | Sequenced `balls` table, legal-ball overs, 0-based `0.1` UI notation |
| **M3** Realtime WS (`<1s` for 50 clients) + replay | Done | Verified 50/50 clients `<1s` (`max 798 ms`), `?since=<seq>`, ring buffer + stall watchdog |
| **M4** Over predictions & live leaderboard | Done | Row-locked on over start, unique per fan/over, `10/3/0` scoring |
| **M5** Fan chat, rate limit, moderation | Done | `5 msgs / 10 s` (`429`), profanity blocklist (`422`), Gemini moderation ready via `GEMINI_API_KEY` |
| **M6** AI commentary & Ask the Match | Done | Non-blocking commentary + intent-only grounded Q&A (batting/bowling/top scorer/bowler/score/RR/overs/wickets) with local fallbacks |
| **M7** Mobile UI, states, a11y | Done | Responsive down to 320px, loading/empty/error states, ARIA roles, `4`/`6`/`W` animations |
| **G1** Multi-instance Redis pub/sub | Done (optional) | Enabled when `REDIS_URL` is set (`SIM_AUTOSTART=false` on replicas) |
| **G2** Innings summary (3 highlights) | Done | Persisted in `innings_summaries` and broadcast on `inningsEnd` |
| **Bonus** Wicket push notifications | Done | Opt-in browser Notification API + Service Worker notification click |
| **Bonus** Offline PWA scorecard | Done | `manifest.webmanifest`, `sw.js` (network-first scorecard cache), `localStorage` snapshot, install prompt |
| **Bonus** Voice "Ask the match" | Done | Web Speech API (`en-IN`), auto-submits spoken question |

*Note: On the live Render Free deployment, `GEMINI_API_KEY` is intentionally kept unset and `AI_COMMENTARY=false` to avoid exposing/exhausting free-tier API quota; all AI features use deterministic grounded fallbacks until a key is added in Render's Environment settings.*

## AI Usage Log
- **Runtime AI (inside the app):** Optional **Google Gemini** (OpenAI-compatible endpoint, configurable via `GEMINI_API_KEY` and `GEMINI_MODEL`, default `gemini-helium`) for (1) non-blocking ball commentary, (2) fan chat abuse classification, (3) Ask the Match intent classification (never supplies score numbers), and (4) 3-highlight innings summaries — each with deterministic local fallbacks.
- **Development assistance:** Used AI coding assistance for production hardening (`config.ts`, `rateLimit.ts`, `ErrorBoundary.tsx`, `wsHub.ts` stall watchdog), deployment configs (`Dockerfile`, `docker-compose.prod.yml`, `Caddyfile`, `render.yaml`), live event animations (`EventOverlay.tsx`), Ask Match batting/bowling intents, PWA/offline/wicket-alerts/voice features, live endpoint verification, and documentation (`README.md`, `ARCHITECTURE.md`). All generated code was typechecked, linted, built, unit-tested (40 passing), and verified live on Render.
