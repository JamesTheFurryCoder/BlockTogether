const { test } = require('node:test');
const assert = require('node:assert/strict');
const stats = { userId: 7, totalSessions: 3, totalPlaytimeMinutes: 76, blocksPlaced: 8, blocksBroken: 7 };
const weather = { location: { name: 'Tacoma' }, weatherCurrent: { temperature_2m: 12, is_day: 1, weather_code: 3 } };
const sessions = [{ id: 11, userId: 7, game: 'maze', startedAt: '2026-12-01T10:00:00Z', endedAt: '2026-12-01T10:10:00Z', durationMinutes: 10 },
  { id: 12, userId: 7, game: 'home-world', startedAt: '2026-12-02T10:00:00Z', endedAt: null, durationMinutes: null }];
const output = { sessionNote: 'Recent sample: one completed and one active session.', summary: 'Three completed sessions.', highlights: ['76 minutes played.'], recommendations: ['Take a break when needed.'], weatherNote: 'Tacoma is 12°C.' };
const response = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const toolCall = (name, args, id = name) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const toolReply = calls => response({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: calls } }] });
const finalReply = body => response({ choices: [{ finish_reason: 'stop', message: { content: typeof body === 'string' ? body : JSON.stringify(body) } }] });
const env = { AI_MODE: 'groq', GROQ_API_KEY: 'fake-test-key', SERVICE_API_KEY: 'internal-test', PLAYER_URL: 'http://player', EXTERNAL_API_URL: 'http://weather' };
const toolChoiceFailure = () => response({ error: { code: 'tool_use_failed', type: 'invalid_request_error',
  message: 'Tool choice is required, but model did not call a tool' } }, 400);

test('AI insight guardrails and tool orchestration', async t => {
  const { generateInsights, validateRequest, validateOutput } = await import('../backend/ai-agent-service/insights.js');
  const request = { userId: 7, city: 'Tacoma' };
  function transport(provider, options = {}) {
    return async (url, opts) => {
      if (url.startsWith('https://api.groq.com/')) return provider(JSON.parse(opts.body));
      assert.equal(opts.headers['x-api-key'], 'internal-test');
      assert.ok(opts.signal instanceof AbortSignal);
      if (url === 'http://player/users/7/stats') return response(options.stats ?? stats, options.playerStatus ?? 200);
      if (url === 'http://player/sessions?userId=7&limit=10&offset=0') return response(options.sessions ?? sessions, options.sessionStatus ?? 200);
      assert.equal(url, 'http://weather/weather?city=Tacoma');
      return response(weather, options.weatherStatus ?? 200);
    };
  }
  await t.test('rejects supplied records and invalid identities before any I/O', () => {
    for (const body of [null, {}, { userId: -1 }, { userId: '7' }, { userId: 7, city: '' }, { userId: 7, city: 'x'.repeat(101) }, { userId: 7, stats }, { question: 'all player stats' }, { userId: 7, url: 'http://other' }, { stats: { ...stats, blocksPlaced: -1 } }]) {
      assert.throws(() => validateRequest(body), e => e.status === 400);
    }
    assert.deepEqual(validateRequest({ userId: 7 }), request);
  });
  await t.test('mock executes all three tools with internal keys and never calls Groq', async () => {
    const r = await generateInsights(request, { env: { ...env, AI_MODE: 'mock' }, fetchImpl: transport(() => assert.fail('Groq called in mock')) });
    assert.equal(r.mode, 'mock'); assert.equal(r.source, 'services'); assert.equal(r.steps, 4);
    assert.deepEqual(r.toolsUsed.map(x => [x.name, x.status]), [['getPlayerStats', 'success'], ['getSessions', 'success'], ['getWeather', 'success']]);
    assert.match(r.sessionNote, /1 completed \(10 minutes\), 1 still active/); assert.match(r.summary, /76/); assert.match(r.weatherNote, /12°C/);
  });
  await t.test('Groq requests tools, receives tool results, then returns validated JSON separately', async () => {
    let n = 0;
    const r = await generateInsights(request, { env, fetchImpl: transport(body => {
      n++;
      if (n <= 3) {
        const expectedTool = ['getPlayerStats', 'getSessions', 'getWeather'][n - 1];
        assert.deepEqual(body.tool_choice, { type: 'function', function: { name: expectedTool } });
        assert.ok(body.messages[0].content.includes('Call ' + expectedTool + ' now'));
        assert.equal(body.temperature, 0.2);
      }
      if (n === 1) { assert.equal(body.tools.length, 3); assert.deepEqual(JSON.parse(body.messages[1].content), request); return toolReply([toolCall('getPlayerStats', { userId: 7 })]); }
      if (n === 2) {
        assert.equal(body.messages.at(-1).role, 'tool');
        assert.equal(JSON.parse(body.messages.at(-1).content).totalSessions, 3);
        return toolReply([toolCall('getSessions', { userId: 7 })]);
      }
      if (n === 3) {
        assert.equal(JSON.parse(body.messages.at(-1).content).returned, 2);
        return toolReply([toolCall('getWeather', { city: 'Tacoma' })]);
      }
      assert.equal(body.tools, undefined); assert.equal(body.response_format.json_schema.strict, true);
      assert.equal(body.tool_choice, undefined);
      assert.doesNotMatch(body.messages[0].content, /Call getPlayerStats|tool-execution phase/);
      assert.equal(JSON.parse(body.messages[1].content).weather.temperatureC, 12);
      return finalReply(output);
    }) });
    assert.equal(r.steps, 4); assert.equal(n, 4); assert.deepEqual(r.highlights, output.highlights);
  });
  await t.test('session failures and malformed or cross-player rows never become invented summaries', async () => {
    for (const options of [{ sessionStatus: 502 }, { sessions: {} },
      { sessions: [{ ...sessions[0], userId: 9 }] }, { sessions: [sessions[0], sessions[0]] },
      { sessions: [{ ...sessions[0], durationMinutes: -1 }] },
      { sessions: [{ ...sessions[1], durationMinutes: 10 }] },
      { sessions: [{ ...sessions[0], endedAt: 'invalid' }] },
      { sessions: Array.from({ length: 11 }, (_, i) => ({ ...sessions[0], id: i + 1 })) }]) {
      await assert.rejects(generateInsights(request, { env: { ...env, AI_MODE: 'mock' },
        fetchImpl: transport(() => assert.fail(), options) }), e => e.status === 502 && /Session history/.test(e.message));
    }
    const empty = await generateInsights(request, { env: { ...env, AI_MODE: 'mock' },
      fetchImpl: transport(() => assert.fail(), { sessions: [] }) });
    assert.match(empty.sessionNote, /No sessions are recorded/);
  });
  await t.test('weather outage is explicit and preserves real stats', async () => {
    const r = await generateInsights(request, { env: { ...env, AI_MODE: 'mock' }, fetchImpl: transport(() => assert.fail(), { weatherStatus: 502 }) });
    assert.equal(r.toolsUsed[2].status, 'error'); assert.equal(r.warnings.length, 1);
    assert.match(r.weatherNote, /unavailable/);
  });
  await t.test('weather cards use retrieved facts even when valid model JSON invents different weather', async () => {
    for (const weatherStatus of [200, 502]) {
      let calls = 0;
      const result = await generateInsights(request, { env, fetchImpl: transport(body => {
        calls++;
        if (body.tools) {
          const name = body.tool_choice.function.name;
          return toolReply([toolCall(name, name === 'getWeather' ? { city: 'Tacoma' } : { userId: 7 })]);
        }
        const observations = JSON.parse(body.messages[1].content);
        assert.equal(observations.stats.savedNonAirBlockEdits, 0);
        assert.equal(observations.stats.blocksInWorld, undefined);
        assert.match(body.messages[0].content, /excludes generated terrain/);
        if (weatherStatus === 200) assert.equal(observations.weather.condition, 'overcast');
        else assert.equal(observations.weather, null);
        return finalReply({ ...output, weatherNote: 'Seattle: 30°C; light rain.' });
      }, { stats: { ...stats, blocksInWorld: 0 }, weatherStatus }) });
      assert.equal(result.weatherNote, weatherStatus === 200 ? 'Tacoma: 12°C; daytime; overcast.' : 'Weather is unavailable.');
      assert.equal(result.steps, 4); assert.equal(calls, 4);
      assert.equal(result.toolsUsed[2].status, weatherStatus === 200 ? 'success' : 'error');
      assert.equal(result.summary, output.summary, 'The gameplay summary still comes from the model');
    }
  });
  await t.test('missing player and malformed player data are errors, not invented summaries', async () => {
    for (const options of [{ playerStatus: 404 }, { stats: { ...stats, userId: 8 } }, { stats: { ...stats, blocksBroken: -1 } }]) {
      await assert.rejects(generateInsights(request, { env: { ...env, AI_MODE: 'mock' }, fetchImpl: transport(() => assert.fail(), options) }), e => [404, 502].includes(e.status));
    }
  });
  await t.test('unknown tools, arbitrary URLs, wrong identities and invalid JSON cannot execute', async () => {
    for (const call of [toolCall('fetch', { url: 'http://attacker' }), toolCall('getPlayerStats', { userId: 9 }), toolCall('getSessions', { userId: 9 }), toolCall('getSessions', { userId: 7, limit: 10000 }), toolCall('getWeather', { city: 'Seattle' }), { ...toolCall('getPlayerStats', {}), function: { name: 'getPlayerStats', arguments: '{' } }]) {
      let calls = 0;
      await assert.rejects(generateInsights(request, { env, fetchImpl: async url => {
        assert.ok(url.startsWith('https://api.groq.com')); calls++; return toolReply([call]);
      } }), e => e.status === 502);
      assert.equal(calls, 1);
    }
  });
  await t.test('repeated or out-of-order tools cannot re-execute a completed handler', async () => {
    let n = 0;
    await assert.rejects(generateInsights(request, { env, fetchImpl: transport(() => { n++; return toolReply([toolCall('getPlayerStats', { userId: 7 }, String(n))]); }) }), /invalid tool call/);
    assert.equal(n, 2);
  });
  await t.test('recovers one tool_use_failed at any selection step and reserves step five for JSON', async t => {
    t.mock.method(console, 'error', () => {});
    for (const failedTool of ['getPlayerStats', 'getSessions', 'getWeather']) {
      let n = 0, retried = false;
      const serviceCalls = [];
      const fetchImpl = transport(body => {
        n++;
        if (!body.tools) return finalReply(output);
        const name = body.tool_choice.function.name;
        if (!retried && name === failedTool) {
          assert.equal(body.temperature, 0.2);
          retried = true;
          return toolChoiceFailure();
        }
        if (retried) assert.equal(body.temperature, 0);
        return toolReply([toolCall(name, name === 'getWeather' ? { city: 'Tacoma' } : { userId: 7 }, String(n))]);
      });
      const result = await generateInsights(request, { env, fetchImpl: (url, options) => {
        if (!url.startsWith('https://api.groq.com/')) serviceCalls.push(url);
        return fetchImpl(url, options);
      } });
      assert.equal(n, 5); assert.equal(result.steps, 5); assert.equal(result.mode, 'groq');
      assert.deepEqual(result.toolsUsed.map(x => [x.name, x.status]),
        [['getPlayerStats', 'success'], ['getSessions', 'success'], ['getWeather', 'success']]);
      assert.equal(serviceCalls.length, 3, 'Recovery must not repeat completed service calls');
    }
  });
  await t.test('a second provider tool rejection stops without a sixth step or invented tools', async t => {
    t.mock.method(console, 'error', () => {});
    let n = 0;
    await assert.rejects(generateInsights(request, { env, fetchImpl: async url => {
      assert.ok(url.startsWith('https://api.groq.com/'), 'No tool was requested, so no handler may run');
      n++; return toolChoiceFailure();
    } }), e => e.status === 502 && /required tool/.test(e.message));
    assert.equal(n, 2);
  });
  await t.test('auth, rate limits, unrelated 400s and server errors never trigger tool-selection recovery', async t => {
    t.mock.method(console, 'error', () => {});
    for (const status of [400, 401, 403, 404, 429, 500, 502]) {
      let n = 0;
      await assert.rejects(generateInsights(request, { env, fetchImpl: async () => {
        n++;
        return response({ error: { code: status === 400 ? 'invalid_request_error' : 'tool_use_failed' } }, status);
      } }), e => e.status === (status === 429 ? 429 : 502));
      assert.equal(n, 1);
    }
  });
  await t.test('oversized parallel tool batches rejected before service calls', async () => {
    let calls = 0;
    await assert.rejects(generateInsights(request, { env, fetchImpl: async url => {
      assert.ok(url.startsWith('https://api.groq.com')); calls++;
      return toolReply(Array.from({ length: 6 }, (_, i) => toolCall('getPlayerStats', { userId: 7 }, String(i))));
    } }), e => e.status === 502);
    assert.equal(calls, 1);
  });
  await t.test('output validation keeps length, blank-text and array limits without exposing rejected content', () => {
    const boundary = { summary: 's'.repeat(1200), sessionNote: 's'.repeat(600), weatherNote: 'w'.repeat(600),
      highlights: Array(4).fill('h'.repeat(400)), recommendations: Array(4).fill('r'.repeat(400)) };
    assert.equal(validateOutput(boundary), boundary);
    for (const bad of [null, [], { ...output, summary: ' ' }, { ...boundary, summary: 's'.repeat(1201) },
      { ...boundary, sessionNote: 's'.repeat(601) }, { ...boundary, weatherNote: 'w'.repeat(601) },
      { ...boundary, highlights: ['h'.repeat(401)] }, { ...output, recommendations: [null] },
      { ...output, highlights: ['\t'] }, { ...output, highlights: Array(5).fill('one') }]) {
      assert.throws(() => validateOutput(bad), e => e.status === 502 && e.validationIssues.length > 0);
    }
    assert.throws(() => validateOutput({ ...output, summary: 'private-model-text'.repeat(100),
      recommendations: [], 'gsk_private_unknown_field': 'do-not-log' }), e => {
      assert.match(e.validationIssues.join(' '), /recommendations must contain 1-4 items; received 0/);
      assert.doesNotMatch(JSON.stringify(e.validationIssues), /private|gsk_|do-not-log/);
      return e.status === 502;
    });
  });
  await t.test('repairs empty final fields for a new player using real observations and the remaining fifth step', async t => {
    const logs = [];
    t.mock.method(console, 'warn', (...args) => logs.push(args));
    const newStats = { ...stats, totalSessions: 0, totalPlaytimeMinutes: 0, blocksPlaced: 0, blocksBroken: 0 };
    const corrected = { summary: 'No completed sessions are recorded yet.', highlights: ['No blocks have been placed or broken.'],
      recommendations: ['Try one short maze session.'], sessionNote: 'No sessions are recorded yet.', weatherNote: 'Tacoma is 12°C.' };
    let n = 0;
    const serviceCalls = [];
    const fetchImpl = transport(body => {
      n++;
      if (body.tools) {
        const name = body.tool_choice.function.name;
        return toolReply([toolCall(name, name === 'getWeather' ? { city: 'Tacoma' } : { userId: 7 })]);
      }
      const observations = JSON.parse(body.messages[1].content);
      assert.equal(observations.stats.totalSessions, 0);
      assert.equal(observations.recentSessions.returned, 0);
      assert.equal(body.tool_choice, undefined);
      assert.equal(body.response_format.json_schema.strict, true);
      if (n === 4) return finalReply({ summary: '', highlights: [], recommendations: [], sessionNote: '', weatherNote: '' });
      assert.equal(n, 5);
      assert.equal(body.temperature, 0);
      assert.match(body.messages[0].content, /recommendations must contain 1-4 items; received 0/);
      assert.doesNotMatch(body.messages[0].content, /suggestions are optional/);
      return finalReply(corrected);
    }, { stats: newStats, sessions: [] });
    const result = await generateInsights(request, { env, fetchImpl: (url, options) => {
      if (!url.startsWith('https://api.groq.com/')) serviceCalls.push(url);
      return fetchImpl(url, options);
    } });
    assert.equal(result.mode, 'groq'); assert.equal(result.steps, 5); assert.equal(n, 5);
    assert.equal(serviceCalls.length, 3); assert.equal(result.toolsUsed.length, 3);
    assert.equal(result.summary, corrected.summary); assert.deepEqual(result.recommendations, corrected.recommendations);
    assert.equal(logs.length, 1); assert.equal(logs[0][1].step, 4);
  });
  await t.test('a tool-selection recovery leaves no sixth request for repairing final output', async t => {
    t.mock.method(console, 'error', () => {});
    t.mock.method(console, 'warn', () => {});
    let n = 0;
    await assert.rejects(generateInsights(request, { env, fetchImpl: transport(body => {
      n++;
      if (n === 1) return toolChoiceFailure();
      if (body.tools) {
        const name = body.tool_choice.function.name;
        return toolReply([toolCall(name, name === 'getWeather' ? { city: 'Tacoma' } : { userId: 7 })]);
      }
      return finalReply({ ...output, recommendations: [] });
    }) }), e => e.status === 502 && /unexpected result/.test(e.message));
    assert.equal(n, 5);
  });
  await t.test('rejects invalid JSON and persistently invalid fields without exceeding five steps', async t => {
    t.mock.method(console, 'warn', () => {});
    for (const result of ['not JSON', { ...output, highlights: 'bad' }, { ...output, recommendations: [] }, { ...output, toolsUsed: ['fake'] }, { summary: 'only summary' }]) {
      let n = 0;
      await assert.rejects(generateInsights(request, { env, fetchImpl: transport(() => {
        n++;
        if (n === 1) return toolReply([toolCall('getPlayerStats', { userId: 7 })]);
        if (n === 2) return toolReply([toolCall('getSessions', { userId: 7 })]);
        if (n === 3) return toolReply([toolCall('getWeather', { city: 'Tacoma' })]);
        return finalReply(result);
      }) }), e => e.status === 502);
      assert.equal(n, result === 'not JSON' ? 4 : 5, 'Only a spare fifth step may repair parsed output');
    }
  });
  await t.test('429 is friendly with retry delay; no silent mock fallback', async () => {
    await assert.rejects(generateInsights(request, { env, fetchImpl: async () => response({}, 429, { 'retry-after': '15' }) }), e => e.status === 429 && e.retryAfterSeconds === 15);
    await assert.rejects(generateInsights(request, { env: { AI_MODE: 'groq' } }), e => e.status === 503);
    await assert.rejects(generateInsights(request, { env: { AI_MODE: 'typo' } }), e => e.status === 500);
  });
});

test('insights HTTP route returns retry metadata and handles timeouts and malformed bodies', async t => {
  const { app } = await import('../backend/ai-agent-service/server.js');
  const realFetch = global.fetch;
  const previous = { AI_MODE: process.env.AI_MODE, GROQ_API_KEY: process.env.GROQ_API_KEY };
  process.env.AI_MODE = 'groq'; process.env.GROQ_API_KEY = 'fake-test-key';
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    global.fetch = realFetch;
    for (const [k, v] of Object.entries(previous)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await new Promise(resolve => server.close(resolve));
  });
  const send = body => realFetch(`http://127.0.0.1:${server.address().port}/insights`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.SERVICE_API_KEY || 'tcss460-secret' }, body,
  });
  global.fetch = async () => response({}, 429, { 'retry-after': '20' });
  const limited = await send(JSON.stringify({ userId: 7 }));
  assert.equal(limited.status, 429); assert.equal(limited.headers.get('retry-after'), '20');
  assert.equal((await limited.json()).retryAfterSeconds, 20);
  global.fetch = async () => { throw new DOMException('Timeout', 'TimeoutError'); };
  const timed = await send(JSON.stringify({ userId: 7 }));
  assert.equal(timed.status, 502); assert.match((await timed.json()).error, /timed out/);
  assert.equal((await send('{')).status, 400);
});
