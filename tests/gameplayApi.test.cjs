const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { installGameplayApi } = require('./helpers/gameplayApi.cjs');

function setup(request) {
  const windowHandlers = new Map();
  const documentHandlers = new Map();
  const context = vm.createContext({
    position: [1, 2, 3],
    window: { location: { reload() {} }, addEventListener: (name, handler) => windowHandlers.set(name, handler) },
    document: { addEventListener: (name, handler) => documentHandlers.set(name, handler) },
  });
  const recording = installGameplayApi(context, request);
  vm.runInContext('const gameplay = createGameplayApi("maze", () => position)', context);
  return { context, windowHandlers, documentHandlers, ...recording };
}

test('leaving during session startup saves queued outcomes and ends the new session', async () => {
  let releaseSession;
  const session = new Promise(resolve => { releaseSession = resolve; });
  const api = setup(async (route) => route === '/api/sessions'
    ? { json: () => session } : {});
  vm.runInContext('gameplay.record("maze_win")', api.context);
  const finishing = api.finishGameplay();
  assert.equal(api.intervals.size, 0);
  releaseSession({ id: 42 });
  await finishing;
  assert.deepEqual(api.gameplayEvents().map(event => event.type), ['position', 'maze_win']);
  assert.ok(api.requests.filter(item => item.route.endsWith('/events'))
    .every(item => item.route === '/api/sessions/42/events'));
  assert.equal(api.requests.filter(item => item.route === '/api/sessions/42' && item.method === 'PATCH').length, 1);
  assert.equal(api.stored.size, 0);
});

test('exit times out stalled events, backs them up, and still ends playtime with keepalive', async () => {
  let eventSent;
  const sent = new Promise(resolve => { eventSent = resolve; });
  const api = setup(async route => {
    if (route === '/api/sessions') return { json: async () => ({ id: 42 }) };
    if (route.endsWith('/events')) { eventSent(); return new Promise(() => {}); }
    return {};
  });
  await sent;
  let timeout;
  api.context.setTimeout = callback => { timeout = callback; return 1; };
  api.context.clearTimeout = () => {};
  vm.runInContext('gameplay.record("maze_win")', api.context);
  const finishing = api.finishGameplay();
  timeout();
  await finishing;
  const saved = JSON.parse(api.stored.get('blocktogether:pending-events:test_player:maze'));
  assert.deepEqual(saved.map(entry => entry.event.type), ['position', 'maze_win']);
  assert.ok(saved.every(entry => entry.sessionId === 42 && entry.event.eventId));
  assert.equal(api.requests.filter(item => item.method === 'PATCH').length, 1);
  assert.ok(api.requests.every(item => item.keepalive));
});

test('hiding a tab flushes its latest movement and pagehide ends the session once', async () => {
  const api = setup();
  await api.flushGameplay();
  api.context.position = [5, 6, 7];
  api.context.document.visibilityState = 'hidden';
  api.documentHandlers.get('visibilitychange')();
  await api.flushGameplay();
  const last = api.gameplayEvents().at(-1);
  assert.deepEqual([last.x, last.y, last.z], [5, 6, 7]);
  api.windowHandlers.get('pagehide')();
  api.windowHandlers.get('pagehide')();
  await api.finishGameplay();
  assert.equal(api.requests.filter(item => item.method === 'PATCH').length, 1);
  assert.equal(api.intervals.size, 0);
});
