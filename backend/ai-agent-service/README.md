# AI agent service

The service uses Node's built-in `fetch`; no Groq SDK or shared `env.js` is needed.
`npm start` loads this directory's `.env` file. Set `AI_MODE=groq`,
`GROQ_API_KEY`, and optionally `GROQ_MODEL` and `API_GATEWAY_URL`
(default `http://localhost:3000`), then start the gateway and backend services.
The gateway supplies internal service keys when forwarding tool requests.

POST `http://localhost:3000/api/ai/insights` with a player ID and optional location:

```json
{
  "userId": 1,
  "city": "Tacoma",
  "state": "Washington",
  "country": "US"
}
```

Or ask a question, such as `{ "question": "Compare all players' gameplay stats" }`.
`question` is optional when `userId` is supplied and must be a nonempty string.
The question and appended lookup details must fit within 5,000 characters.
Requests containing `stats` are rejected: all gameplay statistics are retrieved
through tools. The stats page sends only the player ID and its named weather
location (Tacoma, Washington, US); it does not fetch weather in the browser.
The separate dashboard stats request supplies the numeric cards and break reminder.
Without an ID, the agent can resolve a username mentioned in the question.
Without a location, the agent does not guess the player's city.

`handlers.js` and `tools.js` define these read-only tools:

| Tool | Gateway requests |
|---|---|
| `list_players` | `GET /api/players` |
| `get_player_stats` (`userId`) | `GET /api/players/:id/stats`, preserving every stats field |
| `get_all_player_stats` | List players, then fetch each player's full stats (up to five concurrent requests) |
| `get_weather` (`city`, optional `state`, `country`) | `GET /api/weather?city=...&state=...&country=...` |

`agent.js` exports `runAgent(question, { onStep, signal })`. It receives only the
question, with any player ID and location identifiers included in that question.
It executes
model tool calls, sends each result back with its tool-call ID, and returns
`{ answer, steps, toolsUsed }`. The HTTP endpoint returns
`{ mode: "groq", summary, steps, toolsUsed }`. Tool failures are returned to the
model as errors so it can explain missing data. The agent allows at most six
model turns with a shared 35-second deadline, reserving the last turn for a summary.
Malformed JSON tool arguments can be corrected on the next model turn.
Provider rate limits return HTTP 503; other provider failures return 502.

`AI_MODE=mock` skips Groq and fetches statistics for `userId` through the gateway.
Free-form questions require Groq mode.

Run `node --test tests/aiAgent.test.cjs tests/aiBlockGenerator.test.cjs` from the
repository root for isolated tests using mocked providers and gateway data.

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
