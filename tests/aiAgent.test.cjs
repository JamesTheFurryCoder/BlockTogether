const assert = require('node:assert/strict');
const { test } = require('node:test');
const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
const env = { AI_MODE: 'groq', GROQ_API_KEY: 'test-key', GROQ_MODEL: 'test-model',
  SERVICE_API_KEY: 'internal-test', PLAYER_URL: 'http://player.test/', EXTERNAL_API_URL: 'http://weather.test/' };
const stats = { userId: 7, totalSessions: 6, totalPlaytimeMinutes: 120, blocksPlaced: 80, blocksBroken: 10,
  blocksInWorld: 0, mazeWins: 3, mobArenaWavesWon: 4, gameDeaths: 5, platformRunnerLands: 6, breakReminder: true };
const weather = { location: { name: 'São Paulo' }, weatherCurrent: { temperature_2m: 12, is_day: 1, weather_code: 3 } };
const request = { userId: 7, city: 'São Paulo & coast', state: 'São Paulo', country: 'BR' };

test('Activity 9a-style handlers and agent boundaries', async t => {
  const { runAgent } = await import('../backend/ai-agent-service/agent.js');
  const { runTool } = await import('../backend/ai-agent-service/handlers.js');
  const { tools } = await import('../backend/ai-agent-service/tools.js');
  await t.test('every advertised tool has a scoped HTTP handler with encoded query and internal key', async () => {
    const seen = [];
    const fetchImpl = async (url, options) => {
      const target = new URL(url);
      assert.equal(options.headers['x-api-key'], 'internal-test');
      assert.ok(options.signal instanceof AbortSignal);
      seen.push(target.pathname);
      if (target.pathname === '/users/7/stats') return json({ ...stats, password_hash: 'must-not-reach-model' });
      if (target.pathname === '/sessions') {
        assert.equal(target.searchParams.get('userId'), '7');
        assert.equal(target.searchParams.get('limit'), '10');
        assert.equal(target.searchParams.get('offset'), '0');
        return json([]);
      }
      assert.equal(target.pathname, '/weather');
      assert.equal(target.searchParams.get('city'), request.city);
      assert.equal(target.searchParams.get('state'), request.state);
      assert.equal(target.searchParams.get('country'), 'BR');
      return json(weather);
    };
    const results = {};
    for (const tool of tools) {
      const name = tool.function.name;
      const args = name === 'getWeather' ? { city: request.city, state: request.state, country: 'BR' } : { userId: 7 };
      results[name] = await runTool(name, args, { request, env, fetchImpl });
    }
    assert.deepEqual(results.getPlayerStats, {
      ...Object.fromEntries(Object.entries(stats).filter(([key]) => !['userId', 'blocksInWorld'].includes(key))),
      savedNonAirBlockEdits: 0,
    });
    assert.deepEqual(results.getSessions, { limit: 10, returned: 0, sessions: [] });
    assert.equal(results.getWeather.temperatureC, 12);
    assert.deepEqual(seen, ['/users/7/stats', '/sessions', '/weather']);
  });
  await t.test('weather codes use known service labels and unknown conditions stay explicit', async () => {
    for (const [code, expected] of [[3, 'overcast'], [61, 'slight rain'], [999, 'conditions unavailable (weather code 999)']]) {
      const result = await runTool('getWeather', { city: request.city, state: request.state, country: request.country }, {
        request, env, fetchImpl: async () => json({ ...weather,
          weatherCurrent: { ...weather.weatherCurrent, weather_code: code, is_day: 0 } }),
      });
      assert.equal(result.condition, expected);
      assert.equal(result.note, 'São Paulo: 12°C; nighttime; ' + expected + '.');
    }
  });
  await t.test('rejects unadvertised tools, changed player/location and extra arguments before HTTP', async () => {
    for (const [name, args] of [['list_players', {}], ['get_all_player_stats', {}],
      ['getSessions', { userId: 8 }], ['getPlayerStats', { userId: '7' }],
      ['getWeather', { city: 'Tacoma' }], ['getSessions', { userId: 7, url: 'http://other' }]]) {
      await assert.rejects(runTool(name, args, { request, env,
        fetchImpl: () => assert.fail('Invalid tool made an HTTP request') }), e => e.status === 502);
    }
  });
  await t.test('cancellation stops before provider calls', async () => {
    const controller = new AbortController(); controller.abort();
    await assert.rejects(runAgent(request, { env, signal: controller.signal,
      fetchImpl: () => assert.fail('Cancelled agent made an HTTP request') }), e => e.name === 'AbortError');
  });
  await t.test('generic models omit GPT-OSS parameters and provider 400 has no hidden retry', async () => {
    let n = 0;
    await assert.rejects(runAgent(request, { env, fetchImpl: async (url, options) => {
      n++;
      assert.equal(url, 'https://api.groq.com/openai/v1/chat/completions');
      const body = JSON.parse(options.body);
      assert.equal(body.model, 'test-model');
      assert.equal(body.reasoning_effort, undefined);
      assert.equal(body.include_reasoning, undefined);
      assert.equal(body.parallel_tool_calls, false);
      assert.deepEqual(JSON.parse(body.messages[1].content), request);
      return json({ error: { message: 'Bad provider request' } }, 400);
    } }), e => e.status === 502);
    assert.equal(n, 1);
  });
  await t.test('provider diagnostics redact credentials and omit payloads without changing the public error', async t => {
    const logs = [];
    t.mock.method(console, 'error', (...args) => logs.push(args));
    const secretEnv = { ...env, GROQ_API_KEY: 'private-provider-key', SERVICE_API_KEY: 'private-service-key' };
    await assert.rejects(runAgent(request, { env: secretEnv, fetchImpl: async () => json({
      error: { code: 'invalid_api_key', type: 'invalid_request_error',
        message: 'Rejected private-provider-key / private-service-key / gsk_otherCredential\nTry again.',
        failed_generation: 'private-generated-content' },
      debug: 'private-response-details',
    }, 401) }), e => e.status === 502 && e.message === 'The AI provider could not complete the request. Please try again later.');
    assert.equal(logs.length, 1);
    assert.equal(logs[0][0], 'Groq insight request failed:');
    assert.deepEqual(logs[0][1], { status: 401, stage: 'tool selection', model: 'test-model',
      code: 'invalid_api_key', type: 'invalid_request_error',
      message: 'Rejected [redacted] / [redacted] / [redacted] Try again.' });
    assert.doesNotMatch(JSON.stringify(logs), /private-|gsk_|Authorization|São Paulo/);
    for (const response of [new Response('<html>provider failed</html>', { status: 503 }),
      json({ error: { message: 'x'.repeat(2000) } }, 400)]) {
      await assert.rejects(runAgent(request, { env, fetchImpl: async () => response }), e => e.status === 502);
    }
    assert.equal(logs[1][1].message, 'No JSON error message returned.');
    assert.equal(logs[2][1].message.length, 800);
  });
  await t.test('provider diagnostics identify a failure in final structured output', async t => {
    const logs = [];
    t.mock.method(console, 'error', (...args) => logs.push(args));
    const names = ['getPlayerStats', 'getSessions', 'getWeather'];
    let providerCalls = 0;
    await assert.rejects(runAgent(request, { env, fetchImpl: async (url, options) => {
      if (url.startsWith('https://api.groq.com/')) {
        providerCalls++;
        const body = JSON.parse(options.body);
        if (body.response_format) return json({ error: { message: 'Schema request rejected' } }, 400);
        const name = names[providerCalls - 1];
        return json({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{
          id: 'call-' + providerCalls, type: 'function', function: { name,
            arguments: JSON.stringify(name === 'getWeather'
              ? { city: request.city, state: request.state, country: request.country } : { userId: 7 }) },
        }] } }] });
      }
      if (new URL(url).pathname === '/users/7/stats') return json(stats);
      if (new URL(url).pathname === '/sessions') return json([]);
      return json(weather);
    } }), e => e.status === 502);
    assert.equal(providerCalls, 4);
    assert.equal(logs.length, 1);
    assert.equal(logs[0][1].stage, 'structured output');
    assert.equal(logs[0][1].status, 400);
  });
  await t.test('early text, duplicate call IDs and mixed valid/invalid batches cannot bypass tools', async () => {
    const call = { id: 'one', type: 'function', function: { name: 'getSessions', arguments: '{"userId":7}' } };
    for (const choice of [
      { finish_reason: 'stop', message: { content: 'Invented summary' } },
      { finish_reason: 'tool_calls', message: { tool_calls: [call, call] } },
      { finish_reason: 'tool_calls', message: { tool_calls: [call, { ...call, id: 'two', function: { name: 'unknown', arguments: '{}' } }] } },
    ]) {
      await assert.rejects(runAgent(request, { env, fetchImpl: async url => {
        assert.ok(url.startsWith('https://api.groq.com/'), 'Batch must be checked before any service I/O');
        return json({ choices: [choice] });
      } }), e => e.status === 502);
    }
  });
});
