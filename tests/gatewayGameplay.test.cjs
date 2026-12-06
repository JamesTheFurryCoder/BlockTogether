const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { createRequire } = require('node:module');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function start(file, env) {
  const child = spawn(process.execPath, [path.join(root, file)], {
    cwd: root, env: { ...process.env, ...env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error(`Service did not start: ${output}`)); }, 10000);
    child.stderr.on('data', chunk => { output += chunk; });
    child.stdout.on('data', chunk => {
      output += chunk;
      if (output.includes('running at')) { clearTimeout(timer); resolve(); }
    });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Service exited ${code}: ${output}`)); });
  });
  return child;
}

async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(resolve => { child.once('exit', resolve); child.kill(); });
}

test('gateway records gameplay, persists worlds, and supplies the signed-in player stats view', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'blocktogether-gateway-'));
  const playerPort = await freePort();
  const gatewayPort = await freePort();
  const base = `http://127.0.0.1:${gatewayPort}`;
  const playerEnv = { PORT: String(playerPort), DB_FILE: path.join(directory, 'players.db'), SERVICE_API_KEY: 'integration-key' };
  let player;
  let gateway;
  const weather = {
    location: { name: 'Tacoma', country: 'United States' },
    weatherCurrent: { temperature_2m: 12, is_day: 1 },
    weatherHourly: { temperature_2m: [12, 13] },
    weatherDaily: { temperature_2m_max: [15] },
  };
  const weatherRequests = [];
  let weatherStatus = 200;
  const external = http.createServer((req, res) => {
    weatherRequests.push({ url: req.url, key: req.headers['x-api-key'] });
    res.writeHead(weatherStatus, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(weatherStatus === 200 ? weather : { error: 'Weather unavailable.' }));
  });
  t.after(async () => {
    await stop(gateway);
    await stop(player);
    if (external.listening) await new Promise(resolve => external.close(resolve));
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await new Promise(resolve => external.listen(0, '127.0.0.1', resolve));
  player = await start('backend/player-data-service/server.js', playerEnv);
  gateway = await start('backend/api-gateway/server.js', {
    PORT: String(gatewayPort), PLAYER_URL: `http://127.0.0.1:${playerPort}`, SERVICE_API_KEY: 'integration-key',
    EXTERNAL_API_URL: `http://127.0.0.1:${external.address().port}`,
  });
  const call = async (route, method = 'GET', body, status = 200) => {
    const response = await fetch(`${base}${route}`, { method,
      headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  };
  const account = await call('/api/register', 'POST', { username: 'gateway_builder', password: 'secret123' }, 201);
  const other = await call('/api/register', 'POST', { username: 'other_builder', password: 'secret123' }, 201);
  const userId = account.user.id;
  const session = await call('/api/sessions', 'POST', { userId, game: 'home-world' }, 201);
  assert.ok(session.id);
  await call('/api/sessions', 'POST', { username: 'gateway_builder' }, 400);
  const events = [
    { eventId: 'placed', type: 'block_placed', x: 1, y: 2, z: 3 },
    { eventId: 'broken', type: 'block_broken', x: 0, y: 0, z: 0 },
    { eventId: 'position', type: 'position', x: 1.5, y: 3, z: -1.5 },
  ];
  const eventRoute = `/api/sessions/${session.id}/events`;
  assert.equal((await call(eventRoute, 'POST', { events }, 201)).saved, 3);
  assert.equal((await call(eventRoute, 'POST', { events }, 201)).saved, 0);
  await call(eventRoute, 'POST', { events: [{ ...events[0], eventId: 'bad', timestamp: 'invalid' }] }, 400);
  assert.equal((await call(eventRoute)).length, 3);
  const blocks = [{ x: 1, y: 2, z: 3, blockId: 4 }, { x: 0, y: 0, z: 0, blockId: 0 }];
  const blockRoute = `/api/players/${userId}/blocks`;
  await call(blockRoute, 'POST', { blocks }, 201);
  await call(blockRoute, 'POST', { blocks }, 201);
  await call(blockRoute, 'POST', { blocks: [{ x: 1.2, y: 0, z: 0, blockId: 4 }] }, 400);
  await call(blockRoute, 'POST', { blocks: [{ x: 1, y: 0, z: 0, blockId: 99 }] }, 400);
  assert.equal((await call(blockRoute)).count, 2);
  assert.equal((await call(`/api/players/${other.user.id}/blocks`)).count, 0);
  const endedAt = new Date(Date.parse(session.startedAt) + 65 * 60000).toISOString();
  await call(`/api/sessions/${session.id}`, 'PATCH', { endedAt });
  const stats = await call(`/api/players/${userId}/stats`);
  assert.equal(stats.totalSessions, 1);
  assert.equal(stats.totalPlaytimeMinutes, 65);
  assert.equal(stats.averageSessionMinutes, 65);
  assert.equal(stats.blocksPlaced, 1);
  assert.equal(stats.blocksBroken, 1);
  assert.equal(stats.positionSamples, 1);
  assert.equal(stats.blocksInWorld, 1);
  assert.equal(stats.breakReminder, true);
  assert.equal((await call(`/api/players/${other.user.id}/stats`)).blocksPlaced, 0);

  const gameEvents = ['maze_win', 'mob_arena_wave_win', 'game_death', 'platform_runner_land']
    .map(type => ({ type, eventId: type, x: 0, y: 1, z: 2 }));
  const gameFields = ['mazeWins', 'mobArenaWavesWon', 'gameDeaths', 'platformRunnerLands'];
  for (const field of gameFields) assert.equal(stats[field], 0);
  assert.equal((await call(eventRoute, 'POST', { events: gameEvents }, 201)).saved, 4);
  assert.equal((await call(eventRoute, 'POST', { events: gameEvents }, 201)).saved, 0);
  await call(eventRoute, 'POST', { events: [{ ...gameEvents[0], type: 'unknown_win' }] }, 400);
  const updated = await call(`/api/players/${userId}/stats`);
  for (const field of gameFields) {
    assert.equal(updated[field], 1);
    assert.equal((await call(`/api/players/${other.user.id}/stats`))[field], 0);
  }
  Object.assign(stats, updated);

  await stop(player);
  player = await start('backend/player-data-service/server.js', playerEnv);
  assert.equal((await call(blockRoute)).count, 2);
  assert.deepEqual(await call(`/api/players/${userId}/stats`), stats);

  // Exercise the same loader used by the React stats page, through the gateway.
  const stored = new Map([['blocktogether:username', 'gateway_builder']]);
  const controller = new AbortController();
  const originalFetch = global.fetch;
  let insightResponse;
  let insightStatus = 200;
  let insightSignal;
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.ok(String(url).startsWith('http://localhost:3000/api/'));
    assert.equal(options?.headers?.['x-api-key'], undefined);
    if (String(url).endsWith('/api/ai/insights')) {
      assert.equal(options.method, 'POST');
      assert.equal(options.signal, insightSignal);
      assert.deepEqual(JSON.parse(options.body), {
        userId, city: 'Tacoma', state: 'Washington', country: 'US'
      });
      return new Response(JSON.stringify(insightResponse), {
        status: insightStatus, headers: { 'Content-Type': 'application/json' }
      });
    }
    if (String(url).includes('/stats') || String(url).includes('/weather')) {
      assert.equal(options.signal, controller.signal);
      assert.equal(options.cache, 'no-store');
    }
    return originalFetch(String(url).replace('http://localhost:3000', base), options);
  });
  const originalStorage = Object.getOwnPropertyDescriptor(global, 'sessionStorage');
  Object.defineProperty(global, 'sessionStorage', { configurable: true,
    value: { getItem: key => stored.get(key) || null, setItem: (key, value) => stored.set(key, value) } });
  t.after(() => {
    if (originalStorage) Object.defineProperty(global, 'sessionStorage', originalStorage);
    else delete global.sessionStorage;
  });
  const gatewayApi = await import('../frontend/api/gateway.mjs');
  const { loadPlayerStats } = gatewayApi;
  assert.deepEqual(await loadPlayerStats({ signal: controller.signal }), stats);
  assert.deepEqual(weatherRequests, [], 'Dashboard loading must not retrieve weather');
  assert.equal(stored.get('blocktogether:userId'), String(userId));
  for (weatherStatus of [401, 502]) {
    assert.deepEqual(await loadPlayerStats({ signal: controller.signal }), stats);
  }
  assert.deepEqual(weatherRequests, [], 'Weather failures must not affect dashboard loading');
  stored.set('blocktogether:userId', '999999');
  await assert.rejects(loadPlayerStats({ signal: controller.signal }), error => error.status === 404);
  stored.set('blocktogether:userId', String(userId));

  const requireFrontend = createRequire(path.join(root, 'frontend/package.json'));
  const React = requireFrontend('react');
  const { renderToStaticMarkup } = requireFrontend('react-dom/server');
  const { transformSync } = requireFrontend('esbuild');
  const componentPath = path.join(root, 'frontend/website/pages/stats/PlayerStatsView.jsx');
  const compiled = transformSync(fs.readFileSync(componentPath, 'utf8'), { loader: 'jsx', format: 'cjs' }).code;
  const context = { exports: {}, module: {}, require: specifier =>
    specifier === '../../../api/gateway.mjs' ? gatewayApi : requireFrontend(specifier) };
  vm.runInNewContext(compiled, context);
  const insightController = new AbortController();
  insightSignal = insightController.signal;
  const insightRequest = {
    userId, city: 'Tacoma', state: 'Washington', country: 'US', signal: insightSignal
  };
  insightResponse = {
    mode: 'mock', source: 'services', summary: 'Retrieved statistics summary',
    highlights: ['One maze win.'], recommendations: ['Choose a short goal.'],
    sessionNote: 'One recent completed session.', weatherNote: 'Weather unavailable.',
    toolsUsed: [
      { name: 'getPlayerStats', arguments: { userId }, status: 'success' },
      { name: 'getSessions', arguments: { userId }, status: 'success' },
      { name: 'getWeather', arguments: { city: 'Tacoma', state: 'Washington', country: 'US' }, status: 'error' },
    ], steps: 4, warnings: ['Weather unavailable.'],
  };
  const insight = await gatewayApi.loadPlayerInsights(insightRequest);
  assert.deepEqual(JSON.parse(JSON.stringify(insight)), insightResponse);
  const Result = context.module.exports.InsightResult;
  const resultHtml = renderToStaticMarkup(React.createElement(Result, { result: insight }));
  for (const text of ['Gameplay highlights', 'Recent sessions', 'Next steps', 'How this answer was made',
    'Player statistics service', 'Session history service', 'Weather service', 'Unavailable', '4 of at most 5']) {
    assert.ok(resultHtml.includes(text), `Result must display ${text}`);
  }
  assert.doesNotMatch(resultHtml, /\[object Object\]|undefined/);
  for (const response of [
    { summary: 'Mock summary', toolsUsed: ['get_player_stats'] },
    { ...insight, toolsUsed: [] }, { ...insight, sessionNote: null },
    { ...insight, toolsUsed: insight.toolsUsed.map(tool => tool.name === 'getSessions'
      ? { ...tool, arguments: { userId: userId + 1 } } : tool) },
  ]) {
    insightResponse = response;
    await assert.rejects(gatewayApi.loadPlayerInsights(insightRequest), /unexpected insight/);
  }
  insightStatus = 429;
  insightResponse = { error: 'AI is busy.', retryAfterSeconds: 15 };
  await assert.rejects(gatewayApi.loadPlayerInsights(insightRequest), error =>
    error.status === 429 && error.retryAfterSeconds === 15 && /Try again in 15 seconds/.test(error.message));
  insightStatus = 503;
  insightResponse = { error: 'AI provider is unavailable.' };
  await assert.rejects(gatewayApi.loadPlayerInsights(insightRequest), error =>
    error.status === 503 && error.message === insightResponse.error);
  assert.deepEqual(await loadPlayerStats({ signal: controller.signal }), stats,
    'The dashboard must still work when AI is unavailable');
  insightStatus = 200;
  insightResponse = { summary: ' ' };
  await assert.rejects(gatewayApi.loadPlayerInsights(insightRequest), /unexpected insight/);
  await assert.rejects(gatewayApi.loadPlayerInsights({ userId: -1 }), /valid player ID/);
  controller.abort();
  await assert.rejects(loadPlayerStats({ signal: controller.signal }), error => error.name === 'AbortError');
  const View = context.module.exports.default;
  const html = renderToStaticMarkup(React.createElement(View, { stats, loading: false, error: '' }));
  assert.match(html, /1h 5m/);
  assert.match(html, /Movement samples/);
  assert.match(html, /Blocks placed<\/dt><dd>1/);
  assert.match(html, /Saved blocks in world<\/dt><dd>1/);
  for (const label of ['Maze wins', 'Game deaths', 'Mob-arena waves won', 'Platform-runner landings']) {
    assert.ok(html.includes(`${label}</dt><dd>1`));
  }
  assert.doesNotMatch(html, /undefined|NaN|port 3001/);
  assert.match(html, /Weather location: Tacoma, Washington/);
  assert.match(html, /Loading AI insight/);
  assert.doesNotMatch(html, /Weather is currently unavailable/);
});
