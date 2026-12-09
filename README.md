# BlockTogether

> Items marked **TODO** need information from the team. Search for `TODO` before submitting and remove this note.

## 1. Overview

| | |
|---|---|
| **Project** | BlockTogether, a voxel building and minigame web app with player statistics and healthy-play reminders |
| **Group name** | Pixel Conquer Studios |
| **Group number** | Team 8 |
| **Members** | Abdullah Temori, James Parker Strand, Cristian Acevedo-Villasana |
| **Logo** | TODO: add `docs/logo.png` and show it here with `![Logo](docs/logo.png)` |
| **Demo video** | `docs/groupname_demo.mp4` (TODO: rename to the final file name) |

**Problem and users.** Young players and casual gamers lose track of how long they have played. BlockTogether lets them build in a shared block world, play minigames, and see their own playtime statistics. A break reminder appears after long play (default: more than 60 minutes in the last 24 hours), and an AI assistant explains their stats.

### Final feature status

| Feature | Status |
|---|---|
| Account login and register (hashed passwords) | Implemented |
| Play sessions and gameplay events (full CRUD) | Implemented |
| Player statistics with break reminder | Implemented |
| Weather lookup (external API) | Implemented |
| AI insights in mock mode | Implemented |
| AI block generator from a text prompt | Implemented through the gateway (requires a Groq key) |
| AI agent with tool calling and `toolsUsed` | Implemented; live integration smoke test pending |
| Voxel home world, maze and arena shooter minigames | Implemented; home saves and gameplay tracking use the gateway |
| Gateway-only frontend | Implemented with the existing React views; React Router remains future work |

### Phase II feedback response

| Phase II feedback | How we addressed it |
|---|---|
| TODO | TODO |

## 2. Architecture

### Service catalog

| Service | Port | Single responsibility | Data owned | Calls | Owner |
|---|---|---|---|---|---|
| React frontend | 5173 | Website and games | none | API Gateway only | James |
| API Gateway | 3000 | Only public entry point: routes, key forwarding, `/api/health`, `/docs` | none | All services | Abdullah |
| Player Data Service | 4001 | Accounts, worlds, play sessions, gameplay events, statistics | SQLite `players.db` (users, world_blocks, sessions, events) | none | Abdullah |
| External API Service | 4003 | Weather lookup | none | Open-Meteo APIs | James |
| AI Agent Service | 4004 | AI insights and block generation | none | Groq API; tools call the Player Data and External API services | Cristian |
| Legacy backend | 3001 | Old stats and world saving; being retired | `backend/SqlDatabase` (legacy) | none | all |

### Diagrams

![Microservices architecture](docs/diagrams/architecture.png)

```mermaid
sequenceDiagram
  participant R as React
  participant G as Gateway
  participant A as AI agent
  participant Q as Groq
  participant S as Data services
  R->>G: Player ID and named location
  G->>A: POST /insights with internal key
  loop At most four tool-selection rounds
    A->>Q: Identifiers, schemas, prior observations
    Q-->>A: Tool name and JSON arguments
    A->>A: Validate arguments and tool budget
    A->>S: Stats, recent sessions or weather with key
    S-->>A: Record data or error
    A->>A: Validate data and record tool status
  end
  A->>Q: Separate strict JSON completion
  Q-->>A: Summary and card fields
  opt Invalid fields and a fifth step remains
    A->>Q: Same observations and validation feedback
    Q-->>A: Corrected JSON fields
  end
  A->>A: Validate fields; attach trace and step count
  A-->>G: Result JSON or friendly error
  G-->>R: Preserve status and retry metadata
  R->>R: Validate response; render cards and sources
```

The diagram shows Groq mode. All selection and final-output attempts share a five-request limit. A normal run uses three named tool requests and one final JSON request. The spare fifth step can recover one tool-selection rejection or correct invalid final fields, never both. Mock mode skips Groq and runs three handlers followed by formatting. Source: [AI sequence](docs/diagrams/ai-agent-sequence.mmd).

## 3. Data

The Player Data Service owns all player data in SQLite (Node's built-in `node:sqlite`, no native install). SQL lives in `backend/player-data-service/db.js` and uses only parameterized queries. No other service reads this database.

| Table | Fields |
|---|---|
| `users` | `id`, `username` (unique), `password_hash` (scrypt, never plain text), `created_at` |
| `sessions` | `id`, `user_id` (references users), `game`, `started_at`, `ended_at`, `duration_minutes` |
| `events` | `id`, `session_id` (references sessions), `type` (position, block_placed, block_broken, entity_kill), `x`, `y`, `z`, `created_at`, optional `event_key` for safe retries |
| `world_blocks` | `user_id`, `x`, `y`, `z` (composite key), `block_id` (0 preserves a removed terrain block) |

A user has many sessions, and a session has many events (deleting a session deletes its events).

**Sample records** (from `npm run seed`, which creates 6 users, 26 sessions and 117 events):

```json
{ "id": 1, "username": "demo_player", "createdAt": "2026-11-20T..." }
{ "id": 1, "userId": 1, "game": "home-world", "startedAt": "2026-11-20T03:08:23Z", "endedAt": "2026-11-20T03:43:23Z", "durationMinutes": 35 }
{ "id": 1, "sessionId": 1, "type": "position", "x": -2, "y": 1, "z": 15 }
```

**Why SQLite:** it gives real relations and constraints, needs no server, and lives in one generated file, so graders can run the project immediately. For production we would move to a hosted database such as MySQL and keep the same query module.

The generated `players.db` is not committed. Running `npm run seed` recreates it.

## 4. API

All public routes are on the gateway at `http://localhost:3000`. Interactive documentation (Swagger UI, "Try it out" works):

| Service | Swagger UI |
|---|---|
| API Gateway (complete public API) | http://localhost:3000/docs |
| Player Data Service | http://localhost:4001/docs |
| External API Service | http://localhost:4003/docs |
| AI Agent Service | http://localhost:4004/docs |

| Method | Public path | Service | Purpose |
|---|---|---|---|
| GET | `/api/health` | Gateway | Status of every service (503 if one is down) |
| POST | `/api/register` | Player | Create an account |
| POST | `/api/login` | Player | Log in |
| GET, POST | `/api/players` | Player | List or create players |
| GET | `/api/players/:id` | Player | One player |
| GET | `/api/players/:id/stats` | Player | Playtime, averages, event counts, break reminder |
| GET, POST | `/api/players/:id/blocks` | Player | Load or upsert world edits, up to 1000 per write |
| GET, POST | `/api/sessions` | Player | List or start sessions |
| GET, PATCH, DELETE | `/api/sessions/:id` | Player | Read, end or delete a session |
| GET, POST | `/api/sessions/:id/events` | Player | List or add gameplay events |
| GET | `/api/weather?city=&state=&country=` | External | Weather from Open-Meteo |
| POST | `/api/ai/insights` | AI | AI summary of player stats |
| POST | `/api/ai/blocks` | AI | Block list from a text prompt |

**Errors** always use one shape: `{ "error": "message" }`, with 400, 401, 404, 409 for bad input, 502 when the gateway cannot reach a service, and 503 for unavailable AI configuration. AI insight rate limits return 429 with retry metadata; provider/validation failures return 502.

**Service-to-service composition.** The gateway adds the internal `x-api-key` header to every request and passes each service's status code and body back unchanged. The AI `/insights` route checks that key; its public documentation and health routes do not. The legacy block-generation route does not enforce the internal key. AI handlers call the Player Data and External API services with the key; the browser never sends it.

**OpenAPI lint** (`npm run lint:api`) validates all four specifications, including the AI service.

```text
backend/api-gateway/openapi.yaml: validated
backend/player-data-service/openapi.yaml: validated
backend/external-api-service/openapi.yaml: validated
backend/ai-agent-service/openapi.yaml: validated
Woohoo! Your API descriptions are valid.
```

## 5. AI Agent

**User task:** explain the signed-in player's gameplay and recent sessions, with
weather as optional context. React sends `{userId, city, state, country}` to
`POST /api/ai/insights`. An optional `question` must be about that player.
The agent retrieves the records itself, then returns validated JSON for cards.

| Tool | Inputs | Service request |
|---|---|---|
| `getPlayerStats` | `userId` | Player `GET /users/:id/stats` |
| `getSessions` | `userId` | Player `GET /sessions?userId=:id&limit=10&offset=0` |
| `getWeather` | `city`, optional `state`, `country` | External `GET /weather?...` |

The handlers attach internal API keys and validate returned records. Session
history is the latest ten sessions, including active ones, and is presented
separately from all-time totals. Stats or session failures return an error;
weather failure returns a warning and an honest unavailable state. Saved block
counts exclude untouched generated terrain; the model receives this count as
`savedNonAirBlockEdits`. The weather card uses service data and a fixed
Open-Meteo code mapping, so the model cannot change the displayed condition.

**Example response** (mock mode, empty account):

```json
{
  "mode": "mock",
  "source": "services",
  "summary": "You completed 0 sessions with 0 minutes of total playtime.",
  "highlights": ["You placed 0 blocks and broke 0 blocks."],
  "recommendations": ["Choose a short goal for your next session and take breaks when you need them."],
  "sessionNote": "No sessions are recorded yet. Play a game, exit to home, and refresh.",
  "weatherNote": "Tacoma: 9°C; daytime; overcast.",
  "toolsUsed": [
    {"name":"getPlayerStats","arguments":{"userId":1},"status":"success"},
    {"name":"getSessions","arguments":{"userId":1},"status":"success"},
    {"name":"getWeather","arguments":{"city":"Tacoma"},"status":"success"}
  ],
  "steps": 4,
  "warnings": []
}
```

This is illustrative weather, not a fixed forecast. `summary` allows up to 1200
characters; `highlights` and `recommendations` have 1-4 strings of up to 400
characters; `sessionNote` and `weatherNote` allow up to 600 characters. Both
OpenAPI documents describe the full result. React checks its shape before
rendering cards and “How this answer was made.”

**Guardrails:** at most five provider requests, reserving the last for structured
JSON, and five total tool executions. The agent requests each required tool by
name. One provider `tool_use_failed` rejection can retry at lower temperature;
the failed attempt counts in the five-request limit, and completed tools are
not repeated. If the first final response parses but fails field validation,
the same spare fifth step may request one correction using the retrieved data.
No sixth request is allowed. Other provider errors, malformed JSON and truncated
responses are not retried. Invalid output remains an error after the budget ends.
Tools are allowlisted and bound to the supplied player/location. Input records,
arbitrary URLs, question-only/all-player requests and extra fields are rejected.
The 35-second deadline includes 10-second data-service limits. The server checks
JSON fields/types/lengths and owns the trace; the model cannot invent `toolsUsed`.
429 responses carry a friendly message, `Retry-After`, and `retryAfterSeconds`.
There is no silent fallback from Groq to mock mode.

**Mock:** `AI_MODE=mock` calls all three tools over HTTP and formats deterministic
JSON in four steps, without Groq. **Live:** set `AI_MODE=groq`, a private
`GROQ_API_KEY`, and `GROQ_MODEL` in the AI service's `.env`, then restart it.
Automated tests simulate Groq. Cristian verified live Groq cards for an empty
account on December 6, 2026; repeat the live check after configuration changes.

**Course connection:** the team's Activity 9a `tools.js` → `handlers.js` →
`agent.js` separation expresses tool definitions, service execution and the
model/tool-result loop. `insights.js` adds explicit input/output contracts;
OpenAPI and React connect REST documentation and UI state. See the
[AI service guide](backend/ai-agent-service/README.md) for the file-by-file mapping,
request migration, limits, tests and provider references. Exact lecture slide
references need checking against the course materials.

**Limitations:** output is labelled as AI-generated or mock and can be wrong.
Suggestions are not medical advice; weather does not explain player behaviour.
Session history is a bounded sample. Internal service keys do not implement
per-user authorization. The separate block generator still returns raw coordinate
text and requires Groq even when insights use mock mode.

## 6. Setup and Run

**Prerequisites:** Node.js 24 or newer (the services use Node's built-in `node:sqlite`; Node prints an "experimental" warning, which is expected). No database to install.

```sh
git clone <repository link>
cd <repository folder>
npm run install-all     # installs the root, every service and the frontend
npm run seed            # creates and fills the Player Data Service database
npm run start:services  # starts the Player Data, External API, AI Agent services and the gateway
```

In a second terminal start the website:

```sh
npm start               # Vite at http://localhost:5173
```

TODO: replace the two start steps with a single `npm start` once the root script starts the services and the website together.

**Environment files.** Copy each `.env.example` to `.env` only if you want to change a value. Defaults work out of the box, and the AI service runs in mock mode without a key.

| File | Variables |
|---|---|
| `frontend/.env.example` | `VITE_GATEWAY_URL=http://localhost:3000` (replaces the legacy `VITE_API_BASE_URL`) |
| `backend/api-gateway/.env.example` | `PORT=3000`, `SERVICE_API_KEY=tcss460-secret`, `PLAYER_URL=http://localhost:4001`, `EXTERNAL_API_URL=http://localhost:4003`, `AI_AGENT_URL=http://localhost:4004` |
| `backend/player-data-service/.env.example` | `PORT=4001`, `SERVICE_API_KEY`, `BREAK_AFTER_MINUTES=60` |
| `backend/external-api-service/.env.example` | `PORT=4003`, `SERVICE_API_KEY` |
| `backend/ai-agent-service/.env.example` | `PORT=4004`, `SERVICE_API_KEY`, `AI_MODE=mock`, `GROQ_API_KEY=`, `GROQ_MODEL=openai/gpt-oss-20b`, `PLAYER_URL=http://localhost:4001`, `EXTERNAL_API_URL=http://localhost:4003` |

**URLs:** website `http://localhost:5173`, gateway `http://localhost:3000`, health `http://localhost:3000/api/health`.

**Port already in use?** Stop old copies with `kill -9 $(lsof -ti :3000 -ti :4001 -ti :4003 -ti :4004)` (macOS or Linux) and start again.

### How to test the main features

1. Open `http://localhost:3000/api/health`. Every service should say `up`.
2. Open `http://localhost:5173` and log in with `demo_player` / `password123` (all seeded users use this password), or register a new account.
3. Open the player home, maze or arena shooter from the website and play. Click the game to capture the mouse, move with WASD, jump with Space, and press Esc to release.
4. Open `http://localhost:3000/docs` and use "Try it out" on `GET /api/players/1/stats`. The demo player has a break reminder.
5. Try `GET /api/weather?city=Tacoma&state=Washington&country=US`.
6. Stop the External API Service and call the weather route again: the gateway answers 502 with a friendly message and the rest of the app keeps working.

## 7. Testing

Run with the services started: `npm run test:api` (Node's built-in test runner, file `backend/api-tests/gateway.test.mjs`). Test 10 needs the External API Service stopped: `EXPECT_EXTERNAL_DOWN=1 npm run test:api`. The table below records the earlier team API test report. Re-run these checks against the integrated services before the demo.

| # | Request | Expected | Actual | Result |
|---|---|---|---|---|
| 1 | `GET /api/players/1/stats` | 200, stats with break reminder | 200, stats returned | pass |
| 2 | `POST /api/register`, then `POST /api/login` | 201, then 200 | 201, then 200 | pass |
| 3 | `POST /api/sessions` with `{}` | 400 (userId required) | 400 | pass |
| 4 | `POST /api/login` with a wrong password | 401 | 401 | pass |
| 5 | `GET /api/players/9999` | 404 | 404 | pass |
| 6 | `POST /api/register` with a taken username | 409 | 409 | pass |
| 7 | `POST`, `PATCH`, `DELETE /api/sessions` | 201, 200, 204, then 404 on read | as expected | pass |
| 8 | `POST /api/ai/insights` (`AI_MODE=mock`) | 200, mode `mock` | 200, mode `mock` | pass |
| 9 | `GET /api/weather` without a city | 400 | 400 | pass |
| 10 | `GET /api/weather` with the External API Service stopped | 502 | 502 | pass |
| 11 | `GET http://localhost:4001/users` without `x-api-key` | 401 | 401 | pass |
| 12 | `GET http://localhost:4003/weather` without `x-api-key` | 401 | 401 | pass |
| 13 | `GET /docs` on the gateway, Player Data Service and External API Service | 200 | 200 | pass |

Run `npm run test:ai` for AI guardrail and HTTP integration tests (no live Groq key required). The game tests run with `npm test`. For the gateway gameplay and statistics flow alone, run `node --test tests/playerSave.test.cjs tests/gameplayRecorder.test.cjs tests/gatewayGameplay.test.cjs`. These tests start isolated services with a temporary SQLite database; they do not change your player data.

See the [gameplay integration guide](backend/player-data-service/README.md) for event and session details. The home world records sessions, changed positions once per second, and manual and AI block edits. Replacing an existing block through AI records a break and a placement; unchanged blocks do not add events. Unsent events and world chunks are backed up locally and retried; event IDs prevent replay from increasing counters twice. Playtime is rounded to minutes and includes completed sessions. Saved-block counts exclude untouched generated terrain. Existing data in the legacy port 3001 database is not automatically migrated into the Player Data Service.

## 8. Team

### Contributions and service ownership

| Member | Contributions |
|---|---|
| Abdullah Temori | API Gateway, Player Data Service (database, seed, CRUD, login), OpenAPI and Swagger for the gateway and both data services, API tests, service catalog and README data and API sections |
| James Parker Strand | Made the whole website login page, the landing page, the minigames page. three different minigames like maze game,
platform runner, and a shooter arena game. all three games record user data through the api gateway calls and go into the database. For the APIs, the weather service was designed, which allows you to enter a city, or default to tacoma.
| Cristian Acevedo-Villasana | TODO: gameplay tracking, AI Agent Service |

### AI Assistance

TODO (all members): list the AI tools used (for example, Claude), what they helped with, which AI-suggested code was reviewed and how, and what each of you implemented and tested yourselves. 
Note for Abdullah: I wrote the code for the portions of the project assigned to me. I also used Claude AI as a development assistant to help clean up and refine the code, improve documentation, troubleshoot issues, and assist with organizing and pushing the code into the correct project files. All code for my assigned contributions was written by me. Claude AI was used as an assisting tool for code cleanup, refinement, troubleshooting, documentation improvements, and helping place and push the code into the appropriate files. The implementation and contributions listed above represent my work. Claude helped with login, OpenAPI files, tests and this README; Abdullah ran, tested and committed all of it and can explain every service he owns.
James Parker Strand: used chatgpt codex. The way AI was used for him was that he lays down the foundations or code a system the best he can, then allows for the AI to do any bugfixing, or see any other clever solution that can be used in the future.

### Final Sprint Review

TODO (Sprint 3, same headings as the status reports): Team Status, Sprint Goal, Service Status, Summary of Progress, Backlog Status, Who Did What, Risks and Challenges, Next Steps, plus a short retrospective (what went well, what did not, what we would change).


### Challenges and future work

TODO: add the final team retrospective. Remaining integration work includes a live Groq tool-calling smoke test, review/merge of the combined AI branch, and the final demo. Existing dependency audit findings in the root development tooling need a separate reviewed update.

Future work: add multiplayer for minigames, and multiplayer invites for users in home worlds. Give players their own working avatars

Challenges: The AI tool for generating block structures in home building game can be a bit finicky, may not always work with every click or make the structures awkward. Throughout the quarter, a simple system would be made or prototyped, but when we learned new requirements or knowledge, we had to do a lot of work changing the architecture of the project systems. Like multiplayer mentioned, it is a lot of work than what can be handled for this quarter (never implemented), and instead our focused shifted on making our platform have it’s own solid working foundations of platform systems first.

Lessons learned: If there is always a desire to have a new feature or system, don’t be afraid to learn about implementing those said systems as early as possible

