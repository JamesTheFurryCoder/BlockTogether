// All browser requests go through the public gateway; service keys stay server-side.
export const GATEWAY_URL = (import.meta.env?.VITE_GATEWAY_URL || 'http://localhost:3000').replace(/\/$/, '')

export async function gatewayRequest(path, options = {}) {
  const response = await fetch(`${GATEWAY_URL}${path}`, options)
  if (!response.ok) {
    const result = await response.json().catch(() => ({}))
    const error = new Error(result.error || `The API Gateway returned HTTP ${response.status}.`)
    error.status = response.status
    if (response.status === 429 && Number.isInteger(result.retryAfterSeconds)
        && result.retryAfterSeconds > 0 && result.retryAfterSeconds <= 3600) {
      error.retryAfterSeconds = result.retryAfterSeconds
      error.message += ' Try again in ' + result.retryAfterSeconds + ' seconds.'
    }
    throw error
  }
  return response
}

// Older signed-in tabs have only a username. Resolve that identity once through
// the gateway instead of assuming a seeded player's ID.
export async function getSignedInPlayer(storage = sessionStorage, { signal } = {}) {
  const username = storage.getItem('blocktogether:username')
  if (!username) throw new Error('Please sign in to continue.')
  const id = Number(storage.getItem('blocktogether:userId'))
  if (Number.isSafeInteger(id) && id > 0) return { id, username }
  const response = await gatewayRequest('/api/players', { signal, cache: 'no-store' })
  const players = await response.json()
  const player = players.find(candidate => candidate.username === username)
  if (!player) throw new Error('Your account was not found. Please sign in again.')
  storage.setItem('blocktogether:userId', String(player.id))
  return player
}

const STAT_FIELDS = ['totalSessions', 'totalPlaytimeMinutes', 'averageSessionMinutes',
  'playtimeLast24hMinutes', 'blocksPlaced', 'blocksBroken', 'entityKills', 'positionSamples',
  'mazeWins', 'mobArenaWavesWon', 'gameDeaths', 'platformRunnerLands']

// Numeric dashboard data is loaded independently of the AI provider.
export async function loadPlayerStats({ signal } = {}) {
  signal?.throwIfAborted()
  const player = await getSignedInPlayer(undefined, { signal })
  const options = { signal, headers: { Accept: 'application/json' }, cache: 'no-store' }
  const response = await gatewayRequest(`/api/players/${player.id}/stats`, options)
  const stats = await response.json()
  if (!stats || stats.userId !== player.id
      || !STAT_FIELDS.every(field => Number.isFinite(stats[field]) && stats[field] >= 0)
      || typeof stats.breakReminder !== 'boolean'
      || !(stats.breakReminderMessage === null || typeof stats.breakReminderMessage === 'string')) {
    throw new Error('The stats service returned an unexpected response.')
  }

  return stats
}

// Only lookup identifiers are sent; the agent's tools retrieve statistics, sessions, and weather.
export async function loadPlayerInsights({ userId, city, state, country, signal } = {}) {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new Error('A valid player ID is required to load insights.')
  }
  const response = await gatewayRequest('/api/ai/insights', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ userId, city, state, country }),
    signal,
  })
  const data = await response.json()
  return validateInsightResponse(data, userId)
}

export function validateInsightResponse(data, expectedUserId) {
  const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max
  if (!data || !['mock', 'groq'].includes(data.mode) || data.source !== 'services'
      || !text(data.summary, 1200) || !text(data.sessionNote, 600) || !text(data.weatherNote, 600)
      || !['highlights', 'recommendations'].every(key => Array.isArray(data[key])
        && data[key].length >= 1 && data[key].length <= 4 && data[key].every(v => text(v, 400)))
      || !Array.isArray(data.toolsUsed) || data.toolsUsed.length < 3 || data.toolsUsed.length > 5
      || !data.toolsUsed.every(tool => tool && ['getPlayerStats', 'getSessions', 'getWeather'].includes(tool.name)
        && ['success', 'error'].includes(tool.status) && tool.arguments && typeof tool.arguments === 'object'
        && !Array.isArray(tool.arguments))
      || !['getPlayerStats', 'getSessions'].every(name => data.toolsUsed.some(tool => tool.name === name
        && tool.status === 'success' && Number.isSafeInteger(tool.arguments.userId) && tool.arguments.userId > 0
        && (expectedUserId === undefined || tool.arguments.userId === expectedUserId)))
      || !data.toolsUsed.some(tool => tool.name === 'getWeather')
      || !Number.isInteger(data.steps) || data.steps < 1 || data.steps > 5
      || !Array.isArray(data.warnings) || !data.warnings.every(v => text(v, 600))) {
    throw new Error('The AI service returned an unexpected insight. Please try again.')
  }
  return data
}
