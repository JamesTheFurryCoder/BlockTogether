# AI block generator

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
