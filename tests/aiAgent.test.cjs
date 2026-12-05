const assert = require('node:assert/strict');
const { test } = require('node:test');

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json' }
});
const completion = message => json({ choices: [{ message }] });
const toolCall = (id, name, args = {}) => ({
  id, type: 'function', function: { name, arguments: JSON.stringify(args) }
});
const providerUrl = 'https://api.groq.com/openai/v1/chat/completions';

test('BlockTogether agent, gateway tools, and insights endpoint', async t => {
  const originalFetch = global.fetch;
  const savedEnv = Object.fromEntries(['GROQ_API_KEY', 'GROQ_MODEL', 'API_GATEWAY_URL', 'AI_MODE']
    .map(name => [name, process.env[name]]));
  process.env.GROQ_API_KEY = 'test-key';
  process.env.GROQ_MODEL = 'test-model';
  process.env.API_GATEWAY_URL = 'http://gateway.test:3000/';
  const { runAgent } = await import('../backend/ai-agent-service/agent.js');
  const { runTool } = await import('../backend/ai-agent-service/handlers.js');
  const { tools } = await import('../backend/ai-agent-service/tools.js');
  const { app } = await import('../backend/ai-agent-service/server.js');
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    global.fetch = originalFetch;
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await new Promise(resolve => server.close(resolve));
  });
  const request = (body, key = process.env.SERVICE_API_KEY || 'tcss460-secret') => originalFetch(
    `http://127.0.0.1:${server.address().port}/insights`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': key },
      body: JSON.stringify(body)
    });
  const stats = {
    userId: 7, totalSessions: 6, totalPlaytimeMinutes: 120,
    averageSessionMinutes: 20, playtimeLast24hMinutes: 70,
    blocksPlaced: 80, blocksBroken: 10, entityKills: 2, positionSamples: 45,
    mazeWins: 3, mobArenaWavesWon: 4, gameDeaths: 5, platformRunnerLands: 6,
    blocksInWorld: 70, breakReminder: true, breakReminderMessage: 'Consider a break!'
  };
  const weather = {
    location: { name: 'Tacoma', state_or_region: 'Washington', country: 'United States' },
    weatherCurrent: { temperature_2m: 12 }, weatherHourly: {}, weatherDaily: {}
  };

  await t.test('every advertised tool dispatches to the gateway and preserves all statistics', async () => {
    const seen = [];
    global.fetch = async (url, options) => {
      const target = new URL(url);
      assert.equal(target.origin, 'http://gateway.test:3000');
      assert.ok(options.signal instanceof AbortSignal);
      assert.equal(options.method || 'GET', 'GET');
      seen.push(target.pathname);
      if (target.pathname === '/api/players') return json([{ id: 7, username: 'builder' }]);
      if (target.pathname === '/api/players/7/stats') return json(stats);
      assert.equal(target.pathname, '/api/weather');
      assert.equal(target.searchParams.get('city'), 'São Paulo & coast');
      assert.equal(target.searchParams.get('state'), 'São Paulo');
      assert.equal(target.searchParams.get('country'), 'BR');
      return json(weather);
    };
    const args = {
      list_players: {}, get_player_stats: { userId: 7 }, get_all_player_stats: {},
      get_weather: { city: ' São Paulo & coast ', state: 'São Paulo', country: 'BR' }
    };
    const results = {};
    for (const tool of tools) {
      const name = tool.function.name;
      results[name] = await runTool(name, args[name]);
      assert.equal(results[name].error, undefined, `${name} must have a working handler`);
    }
    assert.deepEqual(results.get_player_stats, stats);
    assert.deepEqual(results.get_all_player_stats, [{ userId: 7, username: 'builder', stats }]);
    assert.deepEqual(results.get_weather, weather);
    assert.deepEqual(seen, ['/api/players', '/api/players/7/stats', '/api/players', '/api/players/7/stats', '/api/weather']);
  });

  await t.test('rejects invalid arguments before making a gateway request', async () => {
    global.fetch = async () => assert.fail('Invalid arguments must not cause a request');
    for (const userId of [0, -1, 1.5, '7', null, undefined]) {
      assert.match((await runTool('get_player_stats', { userId })).error, /positive integer/);
    }
    for (const args of [{}, { city: '' }, { city: ' ' }, { city: 4 }]) {
      assert.match((await runTool('get_weather', args)).error, /city/);
    }
    assert.match((await runTool('get_weather', { city: 'Tacoma', state: 3 })).error, /state/);
    for (const args of [null, [], 'bad']) assert.match((await runTool('list_players', args)).error, /object/);
    assert.match((await runTool('rsvp_event')).error, /Unknown tool/);
  });

  await t.test('reports HTTP, invalid JSON, connection, and timeout failures as tool data', async () => {
    global.fetch = async () => json({ error: 'Player not found.' }, 404);
    assert.deepEqual(await runTool('get_player_stats', { userId: 99 }), { error: 'Player not found.', status: 404 });
    global.fetch = async () => json({}, 502);
    assert.equal((await runTool('list_players')).status, 502);
    global.fetch = async () => new Response('<html>bad gateway</html>', { status: 502 });
    assert.match((await runTool('list_players')).error, /invalid JSON/);
    global.fetch = async () => { throw new TypeError('fetch failed'); };
    assert.match((await runTool('list_players')).error, /could not be reached/);
    global.fetch = async () => { throw new DOMException('expired', 'TimeoutError'); };
    assert.match((await runTool('list_players')).error, /timed out/);
    global.fetch = async () => json({ unexpected: true });
    assert.match((await runTool('get_all_player_stats')).error, /invalid player list/);
  });

  await t.test('all-player lookup retains per-player failures and handles an empty list', async () => {
    global.fetch = async url => url.endsWith('/api/players')
      ? json([{ id: 7, username: 'builder' }, { id: 9, username: 'other' }])
      : url.endsWith('/7/stats') ? json(stats) : json({ error: 'Player not found.' }, 404);
    const results = await runTool('get_all_player_stats');
    assert.deepEqual(results[0].stats, stats);
    assert.equal(results[1].userId, 9);
    assert.equal(results[1].stats.status, 404);
    global.fetch = async () => json([]);
    assert.deepEqual(await runTool('get_all_player_stats'), []);
  });

  await t.test('executes multiple tool calls and sends a valid conversation back to Groq', async () => {
    let modelCalls = 0;
    const trace = [];
    global.fetch = async (url, options) => {
      if (url !== providerUrl) {
        return url.includes('/api/weather?') ? json(weather) : json(stats);
      }
      modelCalls++;
      const body = JSON.parse(options.body);
      assert.equal(body.model, 'test-model');
      assert.equal(body.reasoning_effort, undefined);
      assert.equal(body.include_reasoning, undefined);
      assert.equal(options.headers.Authorization, 'Bearer test-key');
      assert.ok(options.signal instanceof AbortSignal);
      assert.deepEqual(body.tools, tools);
      if (modelCalls === 1) return completion({ role: 'assistant', content: null, tool_calls: [
        toolCall('stats-call', 'get_player_stats', { userId: 7 }),
        toolCall('weather-call', 'get_weather', { city: 'Tacoma' })
      ] });
      assert.equal(body.messages[1].content, 'Explain stats for player 7 and suggest a break in Tacoma');
      assert.equal(body.messages[2].role, 'assistant');
      assert.equal(body.messages[2].tool_calls.length, 2);
      assert.equal(body.messages[3].tool_call_id, 'stats-call');
      assert.deepEqual(JSON.parse(body.messages[3].content), stats);
      assert.equal(body.messages[4].tool_call_id, 'weather-call');
      assert.deepEqual(JSON.parse(body.messages[4].content), weather);
      return completion({ role: 'assistant', content: ' Consider a break after 70 minutes today. ' });
    };
    const result = await runAgent('Explain stats for player 7 and suggest a break in Tacoma', {
      onStep: step => trace.push(step)
    });
    assert.equal(result.answer, 'Consider a break after 70 minutes today.');
    assert.deepEqual(result.toolsUsed, ['get_player_stats', 'get_weather']);
    assert.deepEqual(result.steps, trace);
    assert.deepEqual(trace.map(step => step.type), ['act', 'observe', 'act', 'observe']);
    assert.equal(modelCalls, 2);
  });

  await t.test('can resolve a username before fetching stats', async () => {
    let count = 0;
    global.fetch = async (url, options) => {
      if (url.endsWith('/api/players')) return json([{ id: 7, username: 'builder' }]);
      if (url.endsWith('/api/players/7/stats')) return json(stats);
      const body = JSON.parse(options.body);
      count++;
      if (count === 1) return completion({ content: 'I will look up builder.', tool_calls: [toolCall('list', 'list_players')] });
      if (count === 2) {
        assert.equal(JSON.parse(body.messages.at(-1).content)[0].id, 7);
        return completion({ content: null, tool_calls: [toolCall('stats', 'get_player_stats', { userId: 7 })] });
      }
      return completion({ content: 'Builder has 3 maze wins.', tool_calls: [] });
    };
    const result = await runAgent('How many maze wins does builder have?');
    assert.equal(result.answer, 'Builder has 3 maze wins.');
    assert.deepEqual(result.toolsUsed, ['list_players', 'get_player_stats']);
    assert.equal(result.steps[0].type, 'reason');
  });

  await t.test('allows the model to correct malformed arguments and unknown tools', async () => {
    let count = 0;
    global.fetch = async (url, options) => {
      assert.equal(url, providerUrl, 'Failed calls must not reach the gateway');
      const body = JSON.parse(options.body);
      if (++count === 1) return completion({ content: null, tool_calls: [
        { id: 'broken', type: 'function', function: { name: 'get_player_stats', arguments: '{bad' } },
        toolCall('unknown', 'missing_tool'),
        toolCall('invalid', 'get_player_stats', { userId: -1 })
      ] });
      const errors = body.messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content).error);
      assert.match(errors[0], /valid JSON/);
      assert.match(errors[1], /Unknown tool/);
      assert.match(errors[2], /positive integer/);
      return completion({ content: 'I could not retrieve those statistics.' });
    };
    assert.match((await runAgent('Get stats')).answer, /could not retrieve/);
  });

  await t.test('supports direct answers and bounds repeated tool calls', async () => {
    global.fetch = async () => completion({ content: 'Hello', tool_calls: null });
    assert.deepEqual(await runAgent('Hello'), { answer: 'Hello', steps: [], toolsUsed: [] });
    let modelCalls = 0;
    let gatewayCalls = 0;
    global.fetch = async (url, options) => {
      if (url !== providerUrl) { gatewayCalls++; return json([]); }
      const body = JSON.parse(options.body);
      if (++modelCalls === 6) {
        assert.equal(body.tools, undefined, 'The last turn must request a final answer');
        return completion({ content: 'There are no players to summarize.' });
      }
      return completion({ content: null, tool_calls: [toolCall(`list-${modelCalls}`, 'list_players')] });
    };
    assert.equal((await runAgent('Keep checking')).answer, 'There are no players to summarize.');
    assert.equal(modelCalls, 6);
    assert.equal(gatewayCalls, 5);
  });

  await t.test('validates configuration and provider failures without live API calls', async () => {
    global.fetch = async () => assert.fail('Invalid requests must not reach Groq');
    for (const question of ['', ' ', null, 7, 'x'.repeat(5001)]) {
      await assert.rejects(runAgent(question), /question/);
    }
    delete process.env.GROQ_API_KEY;
    await assert.rejects(runAgent('Hello'), /not configured/);
    process.env.GROQ_API_KEY = 'test-key';
    let attempts = 0;
    global.fetch = async () => ++attempts === 1 ? json({}, 400) : completion({ content: 'Recovered' });
    assert.equal((await runAgent('Hello')).answer, 'Recovered');
    assert.equal(attempts, 2);
    attempts = 0;
    global.fetch = async () => { attempts++; return json({}, 429); };
    await assert.rejects(runAgent('Hello'), error => error.status === 429);
    assert.equal(attempts, 1);
    for (const data of [{}, { choices: [{ message: { content: null } }] }]) {
      global.fetch = async () => json(data);
      await assert.rejects(runAgent('Hello'), /invalid message|empty answer/);
    }
    const controller = new AbortController();
    controller.abort();
    global.fetch = async (url, options) => { options.signal.throwIfAborted(); };
    await assert.rejects(runAgent('Hello', { signal: controller.signal }), { name: 'AbortError' });
  });

  await t.test('uses a bounded reasoning budget for the default GPT-OSS model', async () => {
    delete process.env.GROQ_MODEL;
    try {
      global.fetch = async (url, options) => {
        const body = JSON.parse(options.body);
        assert.equal(body.model, 'openai/gpt-oss-20b');
        assert.equal(body.reasoning_effort, 'low');
        assert.equal(body.include_reasoning, false);
        return completion({ content: 'Summary' });
      };
      assert.equal((await runAgent('Explain my stats')).answer, 'Summary');
    } finally {
      process.env.GROQ_MODEL = 'test-model';
    }
  });

  await t.test('insights gives the agent only the question and lookup identifiers', async () => {
    process.env.AI_MODE = 'groq';
    let modelCalls = 0;
    global.fetch = async (url, options) => {
      if (url !== providerUrl) return url.includes('/weather?') ? json(weather) : json(stats);
      const body = JSON.parse(options.body);
      if (++modelCalls === 1) {
        assert.equal(body.messages.length, 2, 'Only system and user question precede tool retrieval');
        assert.match(body.messages[1].content, /player ID 7/);
        assert.match(body.messages[1].content, /Tacoma/);
        assert.match(body.messages[1].content, /Washington/);
        assert.doesNotMatch(body.messages[1].content, /totalSessions|blocksPlaced|weatherCurrent|Supplied context/);
        return completion({ content: null, tool_calls: [
          toolCall('stats', 'get_player_stats', { userId: 7 }),
          toolCall('weather', 'get_weather', { city: 'Tacoma' })
        ] });
      }
      return completion({ content: 'Take a short break after your latest session.' });
    };
    const response = await request({ userId: 7, city: 'Tacoma', state: 'Washington', country: 'US' });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.mode, 'groq');
    assert.match(body.summary, /short break/);
    assert.deepEqual(body.toolsUsed, ['get_player_stats', 'get_weather']);
    assert.equal(body.steps.length, 4);
  });

  await t.test('insights accepts player IDs and questions, and mock mode retrieves stats through tools', async () => {
    process.env.AI_MODE = 'groq';
    global.fetch = async () => completion({ content: 'Summary' });
    for (const body of [{ userId: 7, city: 'Tacoma' }, { question: 'Compare all players' }]) {
      assert.equal((await request(body)).status, 200);
    }
    process.env.AI_MODE = 'mock';
    global.fetch = async url => { assert.ok(url.endsWith('/api/players/7/stats')); return json(stats); };
    const response = await request({ userId: 7 });
    assert.equal(response.status, 200);
    const fetched = await response.json();
    assert.equal(fetched.mode, 'mock');
    assert.deepEqual(fetched.toolsUsed, ['get_player_stats']);
    assert.match(fetched.summary, /mazeWins/);
    assert.match(fetched.summary, /6 sessions/);
  });

  await t.test('rejects supplied statistics in both Groq and mock modes', async () => {
    global.fetch = async () => assert.fail('Supplied statistics must be rejected before any API call');
    for (const mode of ['groq', 'mock']) {
      process.env.AI_MODE = mode;
      for (const body of [{ stats }, { userId: 7, stats }, { question: 'Summarize', stats: null }]) {
        const response = await request(body);
        assert.equal(response.status, 400);
        assert.match((await response.json()).error, /Do not supply stats/);
      }
    }
  });

  await t.test('insights rejects invalid requests and handles missing keys and rate limits', async () => {
    process.env.AI_MODE = 'groq';
    global.fetch = async () => assert.fail('Invalid inputs must not call the provider');
    assert.equal((await request({ userId: 7 }, 'wrong-key')).status, 401);
    for (const body of [{}, { userId: null }, { userId: -1 }, { question: ' ' }, { question: 'x'.repeat(5001) }, { userId: 7, city: '' }, { userId: 7, question: 'x'.repeat(5000) }]) {
      assert.equal((await request(body)).status, 400, JSON.stringify(body));
    }
    delete process.env.GROQ_API_KEY;
    assert.equal((await request({ userId: 7 })).status, 503);
    process.env.GROQ_API_KEY = 'test-key';
    global.fetch = async () => json({}, 429);
    assert.equal((await request({ userId: 7 })).status, 503);
    global.fetch = async () => completion({ content: null });
    assert.equal((await request({ userId: 7 })).status, 502);
  });
});
