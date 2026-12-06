# AI Agent Service

This service explains one player's gameplay using records retrieved by tools. The
browser sends lookup identifiers through the gateway; it does not preload records
for the agent. `AI_MODE=mock` runs the same HTTP handlers with deterministic prose.

## Setup and request

From the repository root, run `npm run install-all`, `npm run start:services`,
and (in another terminal) `npm start`. The AI service defaults to mock mode on
port 4004. Its `npm start` loads `.env` if present. Copy `.env.example` to `.env`
only when that file does not already exist. Keep `SERVICE_API_KEY` identical
across internal services. `PLAYER_URL` defaults to port 4001 and
`EXTERNAL_API_URL` to port 4003. The browser only uses gateway port 3000.

```sh
curl -i http://localhost:3000/api/ai/insights \
  -H 'Content-Type: application/json' \
  -d '{"userId":1,"city":"Tacoma","state":"Washington","country":"US"}'
```

Use an existing player ID from registration/login. `userId` is required and must
be a positive integer. `city` defaults to Tacoma; optional `state` and `country`
disambiguate the location. Location fields allow 1-100 characters each. An
optional `question` (1-1000 characters) can ask about this player's records.
Supplied `stats`, question-only requests, arbitrary URLs, and extra fields are
rejected. The earlier experimental all-player/free-form interface is replaced
by this scoped contract; the stats page already supplies a player ID.

For live AI, set `AI_MODE=groq`, a private `GROQ_API_KEY`, and
`GROQ_MODEL=openai/gpt-oss-20b` in this service's `.env`, then restart it. Provider
calls in automated tests are simulated. Cristian verified live Groq cards for
an account with no recorded sessions on December 6, 2026. Repeat the live smoke
test after changing provider configuration. Never commit `.env` or put its key
in a screenshot.

## Tools and the course connection

The team adapted the file roles from Activity 9a. This implementation keeps that
separation and makes the tool loop visible and bounded:

| File | Responsibility | Course concept |
|---|---|---|
| `tools.js` | Advertises names and JSON argument schemas | Tool definitions form an allowlist, not executable model code |
| `handlers.js` | Checks exact player/location arguments and calls HTTP services | Service-to-service composition and validation at trust boundaries |
| `agent.js` | Sends schemas to Groq, executes requested tools, returns observations by tool-call ID, asks for final JSON | Agent tool-call/observation loop |
| `insights.js` | Validates HTTP input and model output | Structured output and explicit API contracts |
| `server.js` / `openapi.yaml` | Routes, status codes, Swagger `/docs` | REST service documentation and consistent errors |
| `frontend/api/gateway.mjs` / stats view | Validates response and renders cards and sources | React state, loading/error handling, gateway boundary |

This is a conceptual mapping to the team's Activity 9a file structure. Exact
lecture slide/page references should be added after checking the course material.

| Tool | Inputs | Internal request |
|---|---|---|
| `getPlayerStats` | `userId` | Player service `GET /users/:id/stats` |
| `getSessions` | `userId` | Player service `GET /sessions?userId=:id&limit=10&offset=0` |
| `getWeather` | `city`, optional `state`, `country` | External service `GET /weather?...` |

Handlers add the internal `x-api-key`. They never open another service's database.
Stats/session tools must use the request's player ID. Weather must use its named
location (the UI explicitly labels Tacoma, Washington). Session responses are
validated, stripped to needed fields, and limited to the latest ten sessions,
including active ones. Active sessions have no completed duration. This bounded
sample must not be described as all-time history. An empty history is valid.
The stats handler names the saved-world count `savedNonAirBlockEdits` in its
model observation: it counts saved non-air edits and excludes generated terrain.
Zero saved edits therefore says nothing about whether the game world is empty.

## Loop, structured result and limits

Groq receives the request identifiers/question and tool schemas first. The agent
requires `getPlayerStats`, then `getSessions`, then `getWeather` by name using
`tool_choice`. Each turn explicitly requests one function call; a handler runs
only after the model returns that call with valid arguments. Each
requested handler executes in the server, and its sanitized result is sent back
as a `tool` message with the matching `tool_call_id`. No records are provided
before the corresponding tool call. After all three tools have been attempted,
a separate completion asks for strict JSON; the server validates it again.
This separates tool selection from the provider's structured-output request.

There are at most **five model requests**, with the last reserved for JSON, and
at most **five tool executions** across the whole request. One Groq HTTP 400
`tool_use_failed` during tool selection can retry with lower temperature, only
when all remaining tools and final JSON still fit within five requests. The
failed attempt counts in `steps`; completed handlers are not repeated. When the
first final JSON response parses but fails field validation, a spare fifth step
can request one correction using the same retrieved observations and safe
validation feedback. Selection recovery and output correction share that spare
step, so they cannot produce a sixth request. Other provider errors, truncated
responses and invalid JSON syntax are not retried. A normal run takes
four steps; a recovered run takes five. Mock mode
runs three real HTTP handlers plus formatting (four steps), without calling Groq.

This handles the provider error “Tool choice is required, but model did not call
a tool” while preserving the tool-call/observation loop. A second rejection
returns an error rather than supplying records or generating a mock answer.
See [Groq's tool-choice behavior](https://console.groq.com/docs/tool-use/local-tool-calling).

The final prompt and schema descriptions explicitly require nonblank fields and
1-4 highlights and recommendations, including for a player with no activity.
Descriptions guide generation; the server still enforces lengths and array
sizes. An invalid result logs only the failed rules and step number, never
model text or unknown field names. A failed correction remains a 502 error.

Schema validation checks format, not factual accuracy. For weather, the handler
maps numeric codes using the [Open-Meteo WMO table](https://open-meteo.com/en/docs#weather_variable_documentation)
(for example, code 3 is overcast) and supplies that label to the model. The server
assembles the displayed `weatherNote` directly from those validated observations
in both modes. Unknown codes have an explicit unavailable condition; a failed
weather request stays unavailable. Model prose cannot override this card. This
formatting makes no additional provider or service request. Gameplay summaries
and suggestions remain model-generated and still need human review.

The result fields are:

- `mode`: `mock` or `groq`; `source`: `services`.
- `summary`: plain text, 1-1200 characters.
- `highlights`, `recommendations`: 1-4 strings each, 1-400 characters per string.
- `sessionNote`, `weatherNote`: plain text, 1-600 characters each.
- `toolsUsed`: server-recorded `{name, arguments, status}` entries, at most five.
- `steps`: numeric count, at most five; `warnings`: explicit degradation messages.

The model cannot supply `toolsUsed`, `steps`, or `warnings`. React validates the
response and displays highlights, next steps, recent sessions, weather, and a
“How this answer was made” list. It escapes text normally instead of interpreting
Markdown or rendering HTML from the model. The ordinary stats dashboard works
independently when AI is unavailable. The block generator has a separate raw-text
contract described below.

## Errors and limitations

- Invalid request: 400; missing internal key: 401; missing player: 404.
- Missing Groq configuration: 503; unsupported `AI_MODE`: 500.
- Groq rate limit: 429 with `Retry-After` and `retryAfterSeconds` (bounded 1-3600).
  The gateway preserves both; the page displays a waiting suggestion.
- Invalid model output, unsupported tool/arguments, exhausted budget, unavailable
  player/session service, or timeout: 502. No invented stats or silent mock fallback.
- Weather failure is optional context: return a warning and an error entry for
  that tool while retaining real stats/sessions. Three tool attempts are recorded.

The insight request has a 35-second shared deadline, with 10-second service-call
limits. Tool output is treated as data, not instructions. Only fixed handlers can
execute; the model cannot choose URLs or another player/location. The shared
service key and a client-provided user ID are **not full user authorization**;
per-user access control is a separate project concern. These guardrails reduce
risk but cannot guarantee that generated suggestions are factually correct or
useful. Do not use them for medical advice or infer behaviour from weather.

## Documentation and verification

Swagger UI: `http://localhost:4004/docs`; JSON spec: `/openapi.json`.
The gateway spec documents the same request and result under `/api/ai/insights`.

```sh
npm run test:ai
node --test tests/gatewayGameplay.test.cjs
npm run lint:api
npm --prefix frontend run build
```

Tests use fake Groq responses to cover tool requests/results, strict JSON,
limits, incorrect identities, timeouts and 429 handling. Integration tests launch
real gateway/AI/Player services with a temporary SQLite database and a controlled
weather server. They check empty/completed/active history, another player's
isolation, rendered React cards, service keys and docs. Live Groq and live weather
availability need a separate smoke test; passing simulated tests does not prove
those external providers work with your account.

Provider references: [local tool calling](https://console.groq.com/docs/tool-use/local-tool-calling)
and [structured outputs](https://console.groq.com/docs/structured-outputs).

## AI block generator

Set `GROQ_API_KEY` in this service's `.env`, then run `npm start` from this directory.
`GROQ_MODEL` optionally overrides the default `openai/gpt-oss-20b` model.
This endpoint always uses Groq, independently of the `/insights` endpoint's
`AI_MODE` setting.

The browser sends POST `http://localhost:3000/api/ai/blocks` with `Content-Type: application/json`. The gateway forwards it to this service:

```json
{ "prompt": "Generate a gray castle with four towers and blue roofs" }
```

A successful response has `Content-Type: text/plain; charset=utf-8`. Its body is
the raw text from Groq's message content, unchanged. The system prompt asks for
one block per line as `x,y,z,id`, without a header or explanations, for example:

```text
0,1,0,16
1,1,0,16
0,2,0,23
```

The backend does not parse, validate, expand, deduplicate, or reformat block data.
There is no JSON wrapper, block count, format option, or download attachment.
Frontend developers should read successful responses with `await response.text()`
and implement their own parsing, validation, downloads, and block placement.
The requested text format and palette IDs (4 through 23) are instructions to the
model, not guarantees enforced by the backend.

Ground level is y=0; the requested default structure base is y=1. Prompts may
contain up to 5,000 characters. Output size is limited by the model's response
budget of 4,096 tokens. The prompt requests a miniature of at most 128 blocks.
GPT-OSS models use low reasoning effort so more of the budget is available for
coordinates. Empty or truncated generation is retried once from scratch with
at most 64 blocks and 2,048 tokens; partial designs are never returned.
These block counts are prompt instructions, not server-enforced output limits.
Invalid requests return 400, a missing API key returns 503, and provider failures,
or generation that remains empty or truncated after retry return 502.
Provider rate limits return 503 with a message to wait before retrying. Errors
have JSON bodies with an `error` field. Both attempts share a 60-second deadline.

The player home calls only the API Gateway on port 3000. The gateway's optional
`AI_AGENT_URL` overrides `http://localhost:4004`. Restart the AI service after
updating its code. To configure this service in PowerShell:

```powershell
cd backend/ai-agent-service
Copy-Item .env.example .env
# Edit .env to set your GROQ_API_KEY, then:
npm.cmd start
```

The player home validates and places returned coordinates, saves edits through
the gateway in batches of at most 1,000 blocks, and records gameplay events.

Tests use a mocked provider: `node --test tests/aiBlockGenerator.test.cjs` from the
repository root. No API calls or credits are needed.
