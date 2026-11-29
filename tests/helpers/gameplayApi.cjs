const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

// Run the real recording and lifecycle code with an in-memory gateway and storage.
const source = ['gameplayRecorder.mjs', 'gameplayApi.mjs'].map(file =>
  fs.readFileSync(path.join(__dirname, '../../frontend/game', file), 'utf8')
    .replace(/^import .*$/gm, '').replaceAll('export class ', 'class ')
    .replaceAll('export function ', 'function ')).join('\n');

function installGameplayApi(context, request) {
  const requests = [];
  const stored = new Map();
  const intervals = new Map();
  let sessionId = 0;
  Object.assign(context, {
    crypto: webcrypto,
    sessionStorage: { getItem: key => key === 'blocktogether:username' ? 'test_player' : '9' },
    localStorage: {
      getItem: key => stored.get(key) || null,
      setItem: (key, value) => stored.set(key, value),
      removeItem: key => stored.delete(key),
    },
    getSignedInPlayer: async () => ({ id: 9, username: 'test_player' }),
    gatewayRequest: async (route, options) => {
      requests.push({ route, ...options, body: JSON.parse(options.body) });
      if (request) return request(route, options);
      return { json: async () => ({ id: ++sessionId }) };
    },
    setInterval: callback => { const id = Symbol(); intervals.set(id, callback); return id; },
    clearInterval: id => intervals.delete(id),
  });
  context.setTimeout ??= setTimeout;
  context.clearTimeout ??= clearTimeout;
  vm.runInContext(source, context);
  return {
    requests, stored, intervals,
    flushGameplay: () => vm.runInContext('gameplay.flush()', context),
    finishGameplay: () => vm.runInContext('gameplay.finish()', context),
    gameplayEvents: () => requests.filter(item => item.route.endsWith('/events')).flatMap(item => item.body.events),
    sampleGameplay: () => { for (const callback of intervals.values()) callback(); },
  };
}

module.exports = { installGameplayApi };
