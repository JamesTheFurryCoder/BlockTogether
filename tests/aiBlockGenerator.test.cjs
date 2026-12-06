const assert = require('node:assert/strict');
const { test } = require('node:test');

test('AI block generator passes raw Groq text to the frontend', async t => {
  const { app } = await import('../backend/ai-agent-service/server.js');
  const originalFetch = global.fetch;
  const originalKey = process.env.GROQ_API_KEY;
  const originalModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = 'test-key';
  process.env.GROQ_MODEL = 'openai/gpt-oss-20b';
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = originalKey;
    if (originalModel === undefined) delete process.env.GROQ_MODEL;
    else process.env.GROQ_MODEL = originalModel;
    await new Promise(resolve => server.close(resolve));
  });

  const request = body => originalFetch(`http://127.0.0.1:${server.address().port}/aipromptblocksgenerator`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const provider = (content, finish_reason = 'stop') => new Response(JSON.stringify({
    choices: [{ finish_reason, message: { content } }]
  }), { headers: { 'Content-Type': 'application/json' } });

  await t.test('returns coordinate text unchanged with no JSON wrapper or attachment', async () => {
    const raw = ' -1,1,0,16\r\n0,1,0,23\r\n0,1,0,14\n';
    global.fetch = async (url, options) => {
      assert.equal(url, 'https://api.groq.com/openai/v1/chat/completions');
      const body = JSON.parse(options.body);
      assert.equal(body.messages[0].role, 'system');
      assert.match(body.messages[0].content, /x,y,z,id/);
      assert.equal(body.messages[1].content, 'Build a castle');
      assert.equal(body.response_format, undefined);
      assert.equal(body.reasoning_effort, 'low');
      assert.equal(body.include_reasoning, false);
      assert.match(body.messages[0].content, /at most 128 blocks/);
      assert.equal(body.max_completion_tokens, 4096);
      assert.ok(options.signal instanceof AbortSignal);
      return provider(raw);
    };
    const response = await request({ prompt: ' Build a castle ' });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/plain; charset=utf-8$/);
    assert.equal(response.headers.get('content-disposition'), null);
    assert.equal(await response.text(), raw);
  });

  await t.test('leaves output parsing and validation to the frontend', async () => {
    const raw = '```text\n0,1,0,99\nmalformed row\n```';
    global.fetch = async () => provider(raw);
    const response = await request({ prompt: 'Build a castle' });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), raw);
  });

  await t.test('retries truncated and empty responses as smaller complete designs', async () => {
    const raw = '0,1,0,16\n1,1,0,23\n';
    for (const initial of [provider('0,1,0,16\n1,', 'length'), provider(''), provider(null, 'length')]) {
      const calls = [];
      global.fetch = async (url, options) => {
        calls.push({ body: JSON.parse(options.body), signal: options.signal });
        return calls.length === 1 ? initial : provider(raw);
      };
      const response = await request({ prompt: 'Build a castle' });
      assert.equal(response.status, 200);
      assert.equal(await response.text(), raw, 'never returns the partial first design');
      assert.equal(calls.length, 2);
      assert.match(calls[1].body.messages[0].content, /at most 64 blocks/);
      assert.equal(calls[1].body.max_completion_tokens, 2048);
      assert.equal(calls[1].body.messages[1].content, 'Build a castle');
      assert.equal(calls[0].signal, calls[1].signal, 'retries share the gateway deadline');
    }
  });

  await t.test('does not send GPT-OSS-only parameters to another configured model', async () => {
    process.env.GROQ_MODEL = 'another-model';
    try {
      global.fetch = async (url, options) => {
        const body = JSON.parse(options.body);
        assert.equal(body.model, 'another-model');
        assert.equal(body.reasoning_effort, undefined);
        assert.equal(body.include_reasoning, undefined);
        return provider('0,1,0,16');
      };
      assert.equal((await request({ prompt: 'castle' })).status, 200);
    } finally {
      process.env.GROQ_MODEL = 'openai/gpt-oss-20b';
    }
  });

  await t.test('invalid requests and missing configuration never call the provider', async () => {
    global.fetch = async () => { throw new Error('Provider must not be called'); };
    for (const body of [{}, { prompt: ' ' }, { prompt: 42 }, { prompt: 'x'.repeat(5001) }]) {
      assert.equal((await request(body)).status, 400);
    }
    delete process.env.GROQ_API_KEY;
    assert.equal((await request({ prompt: 'castle' })).status, 503);
    process.env.GROQ_API_KEY = 'test-key';
  });

  await t.test('reports empty or truncated responses and provider failures', async () => {
    for (const content of ['', '  ', null, 42]) {
      global.fetch = async () => provider(content);
      assert.equal((await request({ prompt: 'castle' })).status, 502);
    }
    let calls = 0;
    global.fetch = async () => { calls++; return provider('0,1,0,16\n1,', 'length'); };
    const truncated = await request({ prompt: 'castle' });
    assert.equal(truncated.status, 502);
    assert.match((await truncated.json()).error, /after retrying/);
    assert.equal(calls, 2);
    calls = 0;
    global.fetch = async () => { calls++; return provider('blocked', 'content_filter'); };
    assert.equal((await request({ prompt: 'castle' })).status, 502);
    assert.equal(calls, 1, 'only retries empty or truncated generation');
    global.fetch = async () => new Response('{}', { status: 429 });
    const limited = await request({ prompt: 'castle' });
    assert.equal(limited.status, 503);
    assert.match((await limited.json()).error, /usage limit reached/);
    global.fetch = async () => new Response('{}', { status: 413 });
    const oversized = await request({ prompt: 'castle' });
    assert.equal(oversized.status, 502);
    assert.match((await oversized.json()).error, /token limit/);
    global.fetch = async () => { throw new DOMException('Timed out', 'TimeoutError'); };
    assert.equal((await request({ prompt: 'castle' })).status, 502);
  });
});
