# Krikbuzz Live — Architecture

**Live URL:** https://krikbuzz-live-ly5y.onrender.com/

---

## 1. What This Project Does

Krikbuzz Live is a **mobile-first, real-time cricket match centre** designed for fans watching live on their phones. It keeps every connected viewer synchronized within a second, lets reconnecting fans catch up on missed deliveries without gaps or duplicates, and layers interactive engagement and AI features on top of a single source of truth.

### Key Capabilities
| Feature | What Fans / Admins Can Do |
|---|---|
| **Live Scoreboard & Feed** | Real-time runs, wickets, overs (legal balls only), run rate, full batting/bowling scorecard, and ball-by-ball commentary (`0.1`..`0.6`, `1.1`..`1.6`). |
| **Live Event Animations** | Google-Live-Cricket-style scoreboard animations for every live **FOUR (`4`)**, **SIX (`6`)**, and **WICKET (`W`)**, respecting `prefers-reduced-motion`. |
| **Always-Live Ball Simulator** | Server-side simulator driving match `demo` at **1 ball every 2.5 s** (`SIM_INTERVAL_MS=2500`), looping forever across incrementing innings (`1, 2, 3, ...`) with crash-safe resume from the database. |
| **Lossless Reconnect Replay** | Reconnecting clients send `?since=<lastSeq>` and receive every missed delivery in order before live broadcasts resume; a client stall watchdog also detects silent/half-open proxy WebSockets. |
| **Auth & Roles** | Secure signup/login (`bcryptjs` + `HS256` JWT Bearer tokens). Roles (`fan`, `admin`) are enforced strictly server-side; public signup always creates `fan`. |
| **Over Predictions & Leaderboard** | Fans predict runs for the next unstarted over (`0-5`, `6-10`, `11+`), locked transactionally once the over starts, one pick per fan per over, scored `10 / 3 / 0` with live leaderboard pushes. |
| **Moderated Fan Chat** | Real-time match chat with rate limiting (**5 messages / 10 seconds** → HTTP `429`) and two-layer moderation (local profanity blocklist + optional Gemini abuse classifier → HTTP `422`). |
| **AI Commentary & Innings Summaries** | Async one-line ball commentary (never blocks the live ball feed) and **3-highlight innings summaries** stored when each innings finishes. |
| **Ask the Match (Text + Voice)** | Answers grounded scorecard questions (current score, top scorer, player runs, current batters, current bowler, top bowler, wickets, run rate, overs) and refuses unsupported questions. Supports spoken input (`en-IN`) via the Web Speech API. |
| **PWA & Wicket Notifications** | Installable web app (`manifest.webmanifest` + `sw.js`) with offline scorecard caching (`localStorage` + Service Worker) and opt-in browser notifications for live wickets. |

---

## 2. High-Level System Architecture

```mermaid
flowchart LR
    subgraph Client["Web Client (React 19 + Vite, Mobile-First PWA)"]
        UI["Scoreboard / Ball Feed / Animations / Tabs"]
        Voice["Voice Ask (Web Speech API)"]
        SW["Service Worker (sw.js) + Offline Cache"]
        Notif["Wicket Alerts (Notification API)"]
    end

    subgraph Server["Node.js 20+ Single-Origin Server (Express + ws)"]
        API["REST API (/api/auth, /matches, /predictions, /chat, /ask, /summaries)"]
        RL["Rate Limiters + Helmet CSP + CORS"]
        Hub["WebSocket Hub (/ws) + 200-Ball Ring Buffer"]
        Sim["Ball Simulator (match: demo, 1 ball / 2.5s)"]
        AI["AI Service (Gemini OpenAI-Compatible API + Fallbacks)"]
        Static["Static SPA Serving (client/dist)"]
    end

    subgraph Data["Persistent Storage & Optional Scale-Out"]
        DB[("MySQL 8 / TiDB Cloud Starter\nusers, matches, balls, predictions,\nchat_messages, innings_summaries")]
        Redis[("Redis Pub/Sub (Optional)\nMulti-instance WS fan-out")]
        Gemini["Google Gemini API\n(Optional LLM)"]
    end

    UI -->|HTTPS REST| RL --> API
    UI -->|WSS /ws?matchId=demo&since=seq| Hub
    Voice --> UI
    SW -.->|Offline Scorecard Fallback| UI
    Hub -.->|Wicket Events| Notif
    Static --> UI

    Sim -->|Commit Ball + Lock| DB
    Sim -->|ball / inningsEnd events| Hub
    Sim -.->|Async Commentary / Summary| AI
    API --> DB
    API -->|chat / leaderboard events| Hub
    API -.->|Moderation / Intent Classification| AI
    AI -.-> Gemini

    Hub <-->|Cross-instance fan-out| Redis
```

---

## 3. Component Breakdown

### A. Web Client (`client/`)
* **Framework:** React 19, TypeScript, Vite 8 — built to `client/dist` and served **single-origin** by Express (zero CORS overhead in production).
* **Core modules:**
  * [`client/src/App.tsx`](client/src/App.tsx) — Live state, REST calls (`cache: 'no-store'`), WebSocket connection with exponential backoff + jitter, `4s` **stall watchdog** (REST catch-up after `6s` idle, forced reconnect after `12s` idle), `visibilitychange`/`online` catch-up, `mergeBalls` deduplication, 0-based ball label formatting (`formatBallLabel`: `0.1`..`0.6`, `1.1`..`1.6`), offline snapshot persistence, wicket notifications, and Voice Ask (`SpeechRecognition` with `en-IN` locale).
  * [`client/src/EventOverlay.tsx`](client/src/EventOverlay.tsx) — Non-blocking CSS/SVG scoreboard animations for `FOUR`, `SIX`, and `WICKET`.
  * [`client/src/ErrorBoundary.tsx`](client/src/ErrorBoundary.tsx) — Graceful recovery UI for unexpected render errors.
  * [`client/public/sw.js`](client/public/sw.js) & [`client/public/manifest.webmanifest`](client/public/manifest.webmanifest) — PWA installability, app-shell caching, and network-first offline fallback for public scorecard endpoints. Auth/chat/predictions are never cached.

### B. REST API (`server/src/`)
* **Entry & config:** [`index.ts`](server/src/index.ts), [`app.ts`](server/src/app.ts), [`config.ts`](server/src/config.ts) — Strict production env validation (`DATABASE_URL`, strong `JWT_SECRET`), Helmet CSP (`worker-src 'self'`, `manifest-src 'self'`), configurable `CORS_ORIGIN`, `TRUST_PROXY`, immutable caching for `/assets/*`, `no-cache` for `index.html`, `/sw.js`, and `/manifest.webmanifest`, plus graceful `SIGTERM`/`SIGINT` shutdown and proxy-safe `keepAliveTimeout` (`65s`).
* **Health & readiness:** `GET /api/health` (`{ "status": "ok" }`) and `GET /api/ready` (runs `SELECT 1` against MySQL/TiDB).
* **Auth & RBAC ([`auth.ts`](server/src/auth.ts)):** `bcryptjs` (cost 10) + timing-safe dummy comparison on unknown email, `HS256` JWTs (`7d` expiry), server-side `requireAuth` and `requireRole('admin')` middleware.
* **Rate limiting ([`rateLimit.ts`](server/src/rateLimit.ts), [`chat.ts`](server/src/chat.ts)):** Per-IP sliding/fixed limits on `/api/auth/login`, `/api/auth/signup`, and `/api/matches/:id/ask` (`20 req/min`), plus per-user chat limit (**5 messages / 10 s** → `429` with `Retry-After`).
* **Matches & Scorecard ([`matches.ts`](server/src/matches.ts), [`scorecard.ts`](server/src/scorecard.ts)):** Scorecards are **always derived purely from `balls`** (no drifting counters). Overs count legal balls only; wides/no-balls add runs without incrementing balls.
* **Predictions ([`predictions.ts`](server/src/predictions.ts), [`predictionRoutes.ts`](server/src/predictionRoutes.ts)):** Row-level match lock (`SELECT ... FOR UPDATE`) serializes prediction creation against the first ball of an over so predictions lock atomically. `UNIQUE(match_id, user_id, innings_no, over_no)` prevents double predictions even under concurrent requests.
* **Chat ([`chat.ts`](server/src/chat.ts)):** Persisted in `chat_messages` (preserved across restarts unless `CLEAR_CHAT_ON_START=true`), local normalized profanity/leetspeak blocklist + optional Gemini moderation.
* **Ask the Match ([`askRoutes.ts`](server/src/askRoutes.ts)):** Supports `current_score`, `top_scorer`, `player_runs`, `current_batters`, `current_bowler`, `top_bowler`, `wickets`, `run_rate`, `overs`, and `unsupported`.
* **Innings Summaries ([`inningsSummaries.ts`](server/src/inningsSummaries.ts)):** Generates and stores 3 highlights per completed innings in `innings_summaries` and broadcasts `type: "inningsSummary"` over WebSocket.

### C. WebSocket Hub & Optional Redis Fan-Out ([`wsHub.ts`](server/src/wsHub.ts), [`redisFanout.ts`](server/src/redisFanout.ts))
* Handles upgrades on `/ws?matchId=<id>&since=<seq>` with origin validation, `matchId`/integer checks, `maxConnections` (`2000`), send-buffer backpressure (`1 MB` limit), and `15s` ping/pong heartbeats (`socket.terminate()` on dead peers).
* Maintains an in-memory **200-ball ring buffer** per match so fast reconnects never hit the database; older gaps replay directly from MySQL (`WHERE match_id = ? AND seq > ? ORDER BY seq ASC`).
* **Replay race safety:** While replaying missed balls to a socket, live balls and events are queued in `socket.liveBuffer` / `socket.liveEvents`, then drained in strict `seq` order with deduplication (`ball.seq > socket.lastSent`).
* **Multi-instance scaling (optional):** Setting `REDIS_URL` enables Redis pub/sub (`krikbuzz:fanout:v1`) so multiple API instances share ball, chat, leaderboard, commentary, and innings-summary events. Set `SIM_AUTOSTART=false` on replica instances.

### D. Ball Simulator ([`simulator.ts`](server/src/simulator.ts))
* Runs an endless non-overlapping `setTimeout` loop (`SIM_INTERVAL_MS=2500` → 1 ball every 2.5 seconds; `SIM_OVERS=10` overs/innings).
* Pure functions (`newInnings`, `applyBall`, `replay`, `generateDelivery`) handle strike rotation, wides, no-balls, byes, leg-byes, wickets, and over rollovers — unit tested without a database.
* **Crash recovery:** On startup, `sim.init()` loads the last stored `seq` and replays the latest innings from MySQL so restarts continue seamlessly with zero sequence gaps.
* **Serialization:** A promise chain (`this.chain`) + `withMatchLock` (`SELECT ... FOR UPDATE`) + `UNIQUE(match_id, seq)` prevent races between the timer and admin `POST /api/matches/:id/simulate` calls.

### E. AI Integration & Guardrails ([`ai.ts`](server/src/ai.ts), [`chat.ts`](server/src/chat.ts))
* Uses Google's OpenAI-compatible Gemini endpoint (`https://generativelanguage.googleapis.com/v1beta/openai/chat/completions`), configurable via `GEMINI_API_KEY` and `GEMINI_MODEL` (default `gemini-helium`).
* **How hallucination is prevented:**
  * For **Ask the Match**, Gemini *only* classifies the question into an allowed intent (plus a validated player name from the current innings list). It **never** returns score values or writes the answer text — the backend builds every answer directly from the database scorecard.
  * For **ball commentary** and **innings highlights**, prompts supply strict delivery/scorecard facts only and request strict JSON output with short timeouts (`1.5s`–`4s`).
  * Commentary runs **asynchronously after** the ball is already broadcast over WebSocket, so LLM latency never blocks the live feed.
  * Every AI feature degrades cleanly to deterministic local logic (facts template, regex matcher, profanity blocklist, scorecard highlights) when `GEMINI_API_KEY` is unset or unreachable.
  * To save free-tier quota, per-ball Gemini commentary is skipped when `AI_COMMENTARY=false` or when 0 WebSocket clients are connected.

### F. Persistent Data Model ([`server/schema.sql`](server/schema.sql))
MySQL 8 / TiDB Cloud compatible (`InnoDB`, `utf8mb4`, UTC timestamps):

| Table | Purpose & Key Constraints |
|---|---|
| `users` | Accounts (`email` unique, `password_hash`, `role` enum `fan`/`admin`). |
| `matches` | Match metadata (`demo` match seeded idempotently on boot). |
| `balls` | Append-only delivery log (`UNIQUE(match_id, seq)`, `idx_balls_over`). Source of truth for all scorecards and replays. |
| `predictions` | Fan predictions per over (`UNIQUE(match_id, user_id, innings_no, over_no)`). |
| `chat_messages` | Match chat history indexed by `(match_id, id)`. |
| `innings_summaries` | Stored 3-highlight summaries (`PRIMARY KEY(match_id, innings_no)`, `JSON` highlights). |

*(Note: API/DB `over_no` is 1-based; the React UI formats it as 0-based cricket notation `0.1`..`0.6`, `1.1`..`1.6`.)*

---

## 4. Real-Time Ball & Reconnect Flow

```mermaid
sequenceDiagram
    participant Sim as Ball Simulator
    participant DB as MySQL / TiDB
    participant Hub as WsHub (+ Ring Buffer)
    participant AI as Gemini / Fallback
    participant Fan as Fan Browser (PWA)

    Sim->>DB: TX: SELECT matches FOR UPDATE + INSERT ball (seq=N)
    Sim->>Hub: publish(ball N)
    Hub-->>Fan: WS {"type":"ball","seq":N,...} (< 1s)
    Fan->>Fan: Update feed, animate 4/6/W, notify wicket
    Fan->>DB: GET /api/matches/demo & /scorecard (debounced 120ms)

    par Non-blocking commentary
        Sim->>AI: Generate 1-line commentary from ball facts
        AI-->>Sim: Commentary text
        Sim->>DB: UPDATE balls SET commentary = ? WHERE seq = N
        Sim->>Hub: publishEvent({"type":"commentary","seq":N,...})
        Hub-->>Fan: Update ball N commentary inline
    end

    Note over Fan,Hub: If fan loses network at seq=N and reconnects later
    Fan->>Hub: WS /ws?matchId=demo&since=N
    Hub->>Hub: Buffer live balls while replaying
    Hub->>DB: Replay balls WHERE seq > N (if outside 200-ball ring)
    Hub-->>Fan: Send N+1, N+2, ... in order, then drain live buffer
```

---

## 5. Production Deployment Architecture

Currently deployed on free tiers matched to the **Singapore (`ap-southeast-1`)** region for low latency to India:

```text
GitHub (main branch)
  └── Render Free Blueprint (render.yaml, region: singapore)
        ├── Build: client (Vite) + server (TypeScript)
        ├── Start: node server/dist/initDb.js && exec node server/dist/index.js
        ├── Single Node.js 20 service (serves React SPA + REST API + /ws)
        └── DB: TiDB Cloud Starter (MySQL-compatible, AWS Singapore, TLS via DB_SSL=true)
```

* Also includes a multi-stage non-root [`Dockerfile`](Dockerfile), [`docker-compose.prod.yml`](docker-compose.prod.yml), and [`Caddyfile`](Caddyfile) for zero-sleep VPS deployments (e.g., Oracle Cloud Always Free).

---

## 6. Key Trade-offs

| Decision | Benefit | Trade-off |
|---|---|---|
| **Derive scorecard from `balls` (no mutable counters)** | Single source of truth; impossible for runs/wickets/overs to drift out of sync. | Slightly more read computation per innings (mitigated by limiting scorecard queries to the latest 2 innings). |
| **Single-origin Express serving `client/dist`** | Zero CORS complexity, simpler free deployment (1 service), and same-host `wss://` upgrades. | Frontend isn't served from a separate edge CDN like Vercel (mitigated by `1y immutable` caching on hashed `/assets/*` and Service Worker caching). |
| **200-ball in-memory ring buffer + MySQL fallback** | Fast reconnect replays with zero DB load for brief drops; durable replay for long outages. | Ring buffer is per-process and resets on restart (safe because MySQL holds the full history). |
| **`SELECT ... FOR UPDATE` match row lock** | Strictly prevents race conditions on ball `seq` and late predictions at over boundaries. | Serializes writes per match; fine for dozens of matches, would need partitioning/event queues at massive write scale. |
| **Intent-only LLM classification for Ask the Match** | Zero hallucinated scores or player stats; graceful local regex fallback when Gemini is unavailable. | Supports structured scorecard intents rather than open-ended tactical essays. |
| **MySQL 8 / TiDB Cloud Starter + optional Redis** | Works with zero-cost managed serverless MySQL (`DB_SSL=true`) and single-process WS fan-out out of the box. | Requires enabling `REDIS_URL` before running multiple horizontal API replicas. |
| **Render Free (Singapore) for live demo** | No credit card required, matched region to India & TiDB Singapore, auto-deploys from GitHub. | `0.1 vCPU` / `512 MB RAM`, `15 min` idle sleep (mitigated with `/api/health` keep-alive ping), `5 GB/mo` bandwidth. |

---

## 7. Scaling Analysis: What Breaks First at 100,000 Fans?

1. **Single Node.js instance (WS fan-out & memory):** One process holding 100k TLS WebSocket connections saturates CPU (JSON serialization per socket), memory, and OS file descriptors.
   * *Fix:* Horizontally scale stateless WS edge instances behind an L4/L7 load balancer, keep `SIM_AUTOSTART=true` on a single writer/worker, and connect all instances through **Redis pub/sub** (already implemented in [`redisFanout.ts`](server/src/redisFanout.ts)).
2. **Database read/write pressure:** Every client calling `/api/matches/demo/scorecard` after every ball (100k requests every 2.5 s = 40,000 RPS) overwhelms the DB, and `SELECT ... FOR UPDATE` locks serialize writes.
   * *Fix:* Cache the computed scorecard in Redis / CDN edge (`1s` TTL or invalidated on each ball), push delta state over WS instead of refetching, and keep writes scoped to a single match row/stream.
3. **LLM rate limits & latency:** Running per-ball commentary/moderation synchronously or per-fan would hit provider limits immediately.
   * *Fix:* Commentary and innings summaries run once per match event (not per viewer), asynchronously, with circuit-breaking fallbacks.
4. **Hosting tier limits:** Render Free (`0.1 vCPU`, `512 MB RAM`, `5 GB/mo` bandwidth) is tuned for demos/portfolios, not 100k concurrent fans.
   * *Fix:* Move to autoscaled containers/VMs with multi-AZ managed MySQL + read replicas and managed Redis.
