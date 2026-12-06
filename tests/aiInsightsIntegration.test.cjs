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

test('AI through gateway reads real player stats and sessions, renders cards, and serves docs', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'blocktogether-ai-'));
  const [playerPort, aiPort, gatewayPort] = await Promise.all([freePort(), freePort(), freePort()]);
  const base = `http://127.0.0.1:${gatewayPort}`;
  const aiBase = `http://127.0.0.1:${aiPort}`;
  const key = 'ai-integration-key';
  const children = [];
  let weatherStatus = 200;
  const requests = [];
  const external = http.createServer((req, res) => {
    requests.push({ url: req.url, key: req.headers['x-api-key'] });
    res.writeHead(weatherStatus, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ location: { name: 'Tacoma' }, weatherCurrent: { temperature_2m: 9, is_day: 1, weather_code: 3 } }));
  });
  t.after(async () => {
    for (const child of children.reverse()) await stop(child);
    await new Promise(resolve => external.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await new Promise(resolve => external.listen(0, '127.0.0.1', resolve));
  const urls = { PLAYER_URL: `http://127.0.0.1:${playerPort}`, AI_AGENT_URL: aiBase,
    EXTERNAL_API_URL: `http://127.0.0.1:${external.address().port}`, SERVICE_API_KEY: key };
  children.push(await start('backend/player-data-service/server.js', { ...urls, PORT: String(playerPort), DB_FILE: path.join(directory, 'players.db') }));
  children.push(await start('backend/ai-agent-service/server.js', { ...urls, PORT: String(aiPort), AI_MODE: 'mock', GROQ_API_KEY: '' }));
  children.push(await start('backend/api-gateway/server.js', { ...urls, PORT: String(gatewayPort) }));
  async function call(route, body, expected = 200) {
    const res = await fetch(`${base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const result = await res.json(); assert.equal(res.status, expected, JSON.stringify(result)); return result;
  }
  const account = await call('/api/register', { username: 'ai_builder', password: 'secret123' }, 201);
  const userId = account.user.id;
  const result = await call('/api/ai/insights', { userId, city: 'Tacoma' });
  assert.equal(result.source, 'services'); assert.equal(result.mode, 'mock');
  assert.equal(result.toolsUsed.length, 3); assert.equal(result.steps, 4);
  assert.match(result.sessionNote, /No sessions are recorded/);
  assert.equal(result.weatherNote, 'Tacoma: 9°C; daytime; overcast.');
  assert.deepEqual(result.toolsUsed[0].arguments, { userId });
  assert.deepEqual(requests, [{ url: '/weather?city=Tacoma', key }]);
  const other = await call('/api/register', { username: 'other_builder', password: 'secret123' }, 201);
  await call('/api/sessions', { userId: other.user.id, game: 'maze' }, 201);
  const completed = await call('/api/sessions', { userId, game: 'maze', startedAt: '2026-12-01T10:00:00Z' }, 201);
  const endResponse = await fetch(`${base}/api/sessions/${completed.id}`, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endedAt: new Date(Date.parse(completed.startedAt) + 10 * 60000).toISOString() }) });
  assert.equal(endResponse.status, 200);
  await call('/api/sessions', { userId, game: 'home-world' }, 201);
  const withSessions = await call('/api/ai/insights', { userId });
  assert.match(withSessions.sessionNote, /Recent sample: 2 of at most 10 sessions; 1 completed \(10 minutes\), 1 still active/);
  assert.deepEqual(withSessions.toolsUsed[1], { name: 'getSessions', arguments: { userId }, status: 'success' });
  const direct = await fetch(`${aiBase}/insights`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId }) });
  assert.equal(direct.status, 401);
  await call('/api/ai/insights', { userId: -1 }, 400);
  await call('/api/ai/insights', { userId: 99999 }, 404);
  for (const route of ['/docs/', '/openapi.json', '/health']) assert.equal((await fetch(`${aiBase}${route}`)).status, 200);
  const doc = await (await fetch(`${aiBase}/openapi.json`)).json(); assert.ok(doc.paths['/insights']);
  weatherStatus = 502;
  const degraded = await call('/api/ai/insights', { userId });
  assert.equal(degraded.toolsUsed[2].status, 'error'); assert.equal(degraded.warnings.length, 1);

  const requireFrontend = createRequire(path.join(root, 'frontend/package.json'));
  const React = requireFrontend('react');
  const { renderToStaticMarkup } = requireFrontend('react-dom/server');
  const { transformSync } = requireFrontend('esbuild');
  const componentPath = path.join(root, 'frontend/website/pages/stats/PlayerStatsView.jsx');
  const compiled = transformSync(fs.readFileSync(componentPath, 'utf8'), { loader: 'jsx', format: 'cjs' }).code;
  const context = { exports: {}, module: {}, require: name => name === '../../../api/gateway.mjs' ? { GATEWAY_URL: base } : requireFrontend(name) };
  vm.runInNewContext(compiled, context);
  const { InsightResult } = context.module.exports;
  const { validateInsightResponse } = await import('../frontend/api/gateway.mjs');
  validateInsightResponse(result);
  assert.throws(() => validateInsightResponse({ ...result, recommendations: 'bad' }));
  assert.throws(() => validateInsightResponse({ ...result, toolsUsed: [] }));
  const html = renderToStaticMarkup(React.createElement(InsightResult, { result: degraded }));
  for (const text of ['Gameplay highlights', 'Recent sessions', 'Session history service', 'Next steps', 'Weather context', 'How this answer was made', 'Unavailable', 'Demo insight']) assert.ok(html.includes(text), text);
  const escaped = renderToStaticMarkup(React.createElement(InsightResult, { result: { ...result, summary: '<script>alert(1)</script>' } }));
  assert.ok(!escaped.includes('<script>')); assert.ok(escaped.includes('&lt;script&gt;'));
});

test('gateway preserves AI 429 status, JSON and Retry-After header', async t => {
  const ai = http.createServer((req, res) => {
    assert.equal(req.headers['x-api-key'], 'retry-test-key');
    res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '30' });
    res.end(JSON.stringify({ error: 'AI is busy. Please wait.', retryAfterSeconds: 30 }));
  });
  await new Promise(resolve => ai.listen(0, '127.0.0.1', resolve));
  const port = await freePort();
  let gateway;
  t.after(async () => { await stop(gateway); await new Promise(resolve => ai.close(resolve)); });
  gateway = await start('backend/api-gateway/server.js', { PORT: String(port), AI_AGENT_URL: `http://127.0.0.1:${ai.address().port}`, SERVICE_API_KEY: 'retry-test-key' });
  const res = await fetch(`http://127.0.0.1:${port}/api/ai/insights`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: 1 }),
  });
  assert.equal(res.status, 429); assert.equal(res.headers.get('retry-after'), '30');
  assert.equal((await res.json()).retryAfterSeconds, 30);
});
