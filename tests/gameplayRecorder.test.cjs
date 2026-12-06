const { test } = require('node:test');
const assert = require('node:assert/strict');

function storage() {
  const values = new Map();
  return { getItem: key => values.get(key) || null,
    setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
}

test('recording retries failed event responses with the same IDs and original session', async () => {
  const { GameplayRecorder } = await import('../frontend/game/gameplayRecorder.mjs');
  const local = storage();
  let sessionId = 0;
  let fail = true;
  const events = [];
  const request = async (path, options) => {
    if (path === '/api/sessions') return { json: async () => ({ id: ++sessionId }) };
    if (path.endsWith('/events')) {
      const batch = JSON.parse(options.body).events;
      events.push({ path, batch });
      if (fail) throw new Error('Response lost after server saved the event');
    }
    return {};
  };
  const first = new GameplayRecorder({ username: 'James', playerReady: Promise.resolve({ id: 9 }), storage: local, request });
  first.record('block_placed', 1, 2, 3);
  await assert.rejects(first.flush());
  const original = events[0].batch[0];
  assert.ok(original.eventId);
  fail = false;
  const refreshed = new GameplayRecorder({ username: 'James', playerReady: Promise.resolve({ id: 9 }), storage: local, request });
  await refreshed.ready;
  refreshed.record('block_broken', 4, 5, 6);
  await refreshed.flush();
  assert.deepEqual(events[1], { path: '/api/sessions/1/events', batch: [original] });
  assert.equal(events[2].path, '/api/sessions/2/events');
  assert.equal(local.getItem('blocktogether:pending-events:James'), null);
});

test('recording batches large bursts and retries session startup and failed session endings', async () => {
  const { GameplayRecorder } = await import('../frontend/game/gameplayRecorder.mjs');
  const local = storage();
  let startCalls = 0;
  let failEnd = true;
  const batches = [];
  const request = async (path, options) => {
    if (path === '/api/sessions') {
      if (++startCalls === 1) throw new Error('Gateway down');
      return { json: async () => ({ id: startCalls }) };
    }
    if (options.method === 'PATCH' && failEnd) throw new Error('Gateway down');
    if (path.endsWith('/events')) batches.push(JSON.parse(options.body).events);
    return {};
  };
  const recorder = new GameplayRecorder({ username: 'James', playerReady: Promise.resolve({ id: 9 }), storage: local, request });
  await assert.rejects(recorder.ready);
  for (let n = 0; n < 525; n++) recorder.record('block_placed', n, 0, 0);
  await recorder.flush();
  assert.deepEqual(batches.map(batch => batch.length), [100, 100, 100, 100, 100, 25]);
  await assert.rejects(recorder.close());
  assert.ok(local.getItem('blocktogether:pending-session-ends:James'));
  failEnd = false;
  const refreshed = new GameplayRecorder({ username: 'James', playerReady: Promise.resolve({ id: 9 }), storage: local, request });
  await refreshed.flush();
  assert.equal(local.getItem('blocktogether:pending-session-ends:James'), null);
});

test('each game starts its own session and restores only its own pending events', async () => {
  const { GameplayRecorder } = await import('../frontend/game/gameplayRecorder.mjs');
  const local = storage();
  const requests = [];
  let nextId = 0;
  let failMaze = true;
  const request = async (path, options) => {
    const body = JSON.parse(options.body);
    requests.push({ path, body });
    if (path === '/api/sessions') return { json: async () => ({ id: ++nextId }) };
    if (path === '/api/sessions/1/events' && failMaze) throw new Error('Maze save interrupted');
    return {};
  };
  const options = { username: 'James', playerReady: Promise.resolve({ id: 9 }), storage: local, request };
  const maze = new GameplayRecorder({ ...options, game: 'maze' });
  maze.record('maze_win', 1, 2, 3);
  await assert.rejects(maze.flush());
  const original = requests.find(item => item.path.endsWith('/events')).body.events[0];
  const arena = new GameplayRecorder({ ...options, game: 'arena-shooter' });
  arena.record('entity_kill', 4, 5, 6);
  await arena.flush();
  assert.ok(local.getItem('blocktogether:pending-events:James:maze'));
  assert.equal(local.getItem('blocktogether:pending-events:James:arena-shooter'), null);
  const arenaEvents = requests.filter(item => item.path === '/api/sessions/2/events').flatMap(item => item.body.events);
  assert.deepEqual(arenaEvents.map(event => event.type), ['entity_kill']);
  failMaze = false;
  const restored = new GameplayRecorder({ ...options, game: 'maze' });
  await restored.flush();
  assert.deepEqual(requests.filter(item => item.path === '/api/sessions').map(item => item.body.game),
    ['maze', 'arena-shooter', 'maze']);
  assert.deepEqual(requests.filter(item => item.path === '/api/sessions/1/events').at(-1).body.events, [original]);
  assert.equal(local.getItem('blocktogether:pending-events:James:maze'), null);
});
