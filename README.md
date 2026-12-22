# Krikbuzz Live

Real-time cricket match centre: live scoreboard, ball-by-ball feed, predictions, fan chat and AI.
Status: **Day 1 done** (auth, data model, scorecard, ball simulator, REST). WebSocket hub is Day 2.

## Stack
Node 20+, Express, TypeScript, MySQL 8 (`mysql2`), Vitest + Supertest. Client (React + Vite) comes on Day 2.

## Run locally
```bash
docker compose up -d                 # MySQL 8 on :3306 (db "krikbuzz", root/root)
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
TEST_DATABASE_URL=mysql://root:root@127.0.0.1:3306/krikbuzz_test npm test   # + API contract tests
```
The contract tests **drop and recreate** the tables in `TEST_DATABASE_URL`. Use a throwaway database.

## API (so far)
| Method | Path | Notes |
|---|---|---|
| GET | `/api/health` | `{ "status": "ok" }` |
| POST | `/api/auth/signup` | `{email,password,name}` → `{token,user}` (201). 409 if the email exists |
| POST | `/api/auth/login` | `{email,password}` → `{token,user}` |
| GET | `/api/auth/me` | Bearer token |
| GET | `/api/matches` | `{ "matches": [...] }` |
| GET | `/api/matches/:id` | match + latest innings summary |
| GET | `/api/matches/:id/scorecard` | latest two innings, batters and bowlers |
| GET | `/api/matches/:id/balls?since=<seq>` | `{ "balls": [...] }`, every ball after `seq`, in order |
| POST | `/api/matches/:id/simulate` | admin only. Optional `{balls: 1..60}` |

## Data model decisions
- `balls` has `UNIQUE(match_id, seq)`; `seq` only ever increases. The scorecard is always derived from `balls`, never from stored counters.
- Overs count **legal balls only** (wides and no-balls add runs but not balls). Overs print as `4.3`. Run rate = `runs / legalBalls * 6`.
- `over` is **1-based** (over 1 is the first over). `ball` in a ball message is the number of legal balls completed in that over after the delivery (0 to 6).
- The demo match loops forever by incrementing the innings number (1, 2, 3, ...). Nothing is deleted, so a reconnecting client's `seq` stays valid.
- The simulator rebuilds its state from the database on start, so restarts resume with no seq gap.
