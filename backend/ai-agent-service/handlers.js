// Tools read through the gateway, which supplies internal service keys.
async function callApi(path, { signal } = {}) {
  const base = (process.env.API_GATEWAY_URL || 'http://localhost:3000').replace(/\/+$/, '');
  try {
    const response = await fetch(`${base}${path}`, {
      headers: { Accept: 'application/json' },
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
        : AbortSignal.timeout(30_000)
    });
    let data;
    try {
      data = await response.json();
    } catch {
      return { error: 'The API Gateway returned invalid JSON.', status: response.status };
    }
    if (!response.ok) {
      return {
        error: typeof data?.error === 'string' ? data.error : 'The API Gateway request failed.',
        status: response.status
      };
    }
    return data;
  } catch (error) {
    return { error: error.name === 'TimeoutError' || error.name === 'AbortError'
      ? 'The API Gateway request timed out or was cancelled.'
      : 'The API Gateway could not be reached.' };
  }
}

export async function runTool(name, args = {}, options = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { error: 'Tool arguments must be an object.' };
  }
  switch (name) {
    case 'list_players':
      return callApi('/api/players', options);
    case 'get_player_stats':
      if (!Number.isSafeInteger(args.userId) || args.userId <= 0) {
        return { error: 'userId must be a positive integer.' };
      }
      // Preserve every statistic, including minigame counters and break reminders.
      return callApi(`/api/players/${args.userId}/stats`, options);
    case 'get_all_player_stats': {
      const players = await callApi('/api/players', options);
      if (players?.error) return players;
      if (!Array.isArray(players) || players.some(player => !Number.isSafeInteger(player?.id) || player.id <= 0)) {
        return { error: 'The API Gateway returned an invalid player list.' };
      }
      // Associate individual errors with their player instead of dropping them.
      const results = [];
      for (let offset = 0; offset < players.length; offset += 5) {
        results.push(...await Promise.all(players.slice(offset, offset + 5).map(async player => ({
          userId: player.id,
          username: player.username,
          stats: await callApi(`/api/players/${player.id}/stats`, options)
        }))));
      }
      return results;
    }
    case 'get_weather': {
      if (typeof args.city !== 'string' || !args.city.trim()) {
        return { error: 'city must be a nonempty string.' };
      }
      const query = new URLSearchParams({ city: args.city.trim() });
      for (const key of ['state', 'country']) {
        if (args[key] !== undefined) {
          if (typeof args[key] !== 'string') return { error: `${key} must be a string.` };
          if (args[key].trim()) query.set(key, args[key].trim());
        }
      }
      return callApi(`/api/weather?${query}`, options);
    }
    default:
      return { error: `Unknown tool: ${name}` };
  }
}
