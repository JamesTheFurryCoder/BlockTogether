import { InsightError, fail, object, text } from './insights.js';
import { SESSION_LIMIT, weatherArguments } from './tools.js';

const requiredCounts = ['totalSessions', 'totalPlaytimeMinutes', 'blocksPlaced', 'blocksBroken'];
const otherCounts = ['averageSessionMinutes', 'playtimeLast24hMinutes', 'blocksInWorld', 'entityKills',
  'positionSamples', 'mazeWins', 'mobArenaWavesWon', 'gameDeaths', 'platformRunnerLands'];
// Open-Meteo WMO labels: https://open-meteo.com/en/docs#weather_variable_documentation
const weatherConditions = {
  0: 'clear sky', 1: 'mainly clear', 2: 'partly cloudy', 3: 'overcast',
  45: 'fog', 48: 'depositing rime fog',
  51: 'light drizzle', 53: 'moderate drizzle', 55: 'dense drizzle',
  56: 'light freezing drizzle', 57: 'dense freezing drizzle',
  61: 'slight rain', 63: 'moderate rain', 65: 'heavy rain',
  66: 'light freezing rain', 67: 'heavy freezing rain',
  71: 'slight snowfall', 73: 'moderate snowfall', 75: 'heavy snowfall', 77: 'snow grains',
  80: 'slight rain showers', 81: 'moderate rain showers', 82: 'violent rain showers',
  85: 'slight snow showers', 86: 'heavy snow showers',
  95: 'thunderstorm', 96: 'thunderstorm with slight hail', 97: 'heavy thunderstorm',
  99: 'thunderstorm with heavy hail',
};

export function validateToolArguments(name, args, request) {
  if (!object(args)) fail(502, 'The AI supplied invalid tool arguments.');
  const expected = name === 'getPlayerStats' || name === 'getSessions'
    ? { userId: request.userId } : name === 'getWeather' ? weatherArguments(request) : null;
  if (!expected || Object.keys(args).length !== Object.keys(expected).length
      || !Object.keys(expected).every(k => args[k] === expected[k])) {
    fail(502, 'The AI requested an unsupported tool or arguments.');
  }
  return args;
}
function cleanStats(raw, userId) {
  if (!object(raw) || raw.userId !== userId
      || !requiredCounts.every(k => Number.isSafeInteger(raw[k]) && raw[k] >= 0)) {
    fail(502, 'Unexpected player statistics.');
  }
  const result = Object.fromEntries(requiredCounts.map(k => [k, raw[k]]));
  for (const key of otherCounts) {
    if (raw[key] !== undefined) {
      if (!Number.isSafeInteger(raw[key]) || raw[key] < 0) fail(502, 'Unexpected player statistic.');
      // The Player service counts saved non-air edits, not generated terrain.
      result[key === 'blocksInWorld' ? 'savedNonAirBlockEdits' : key] = raw[key];
    }
  }
  if (raw.breakReminder !== undefined) {
    if (typeof raw.breakReminder !== 'boolean') fail(502, 'Unexpected break reminder.');
    result.breakReminder = raw.breakReminder;
  }
  return result;
}
function cleanSessions(rows, userId) {
  if (!Array.isArray(rows) || rows.length > SESSION_LIMIT) fail(502, 'Unexpected session history.');
  const ids = new Set();
  const sessions = rows.map(row => {
    if (!object(row) || !Number.isSafeInteger(row.id) || row.id <= 0 || ids.has(row.id)
        || row.userId !== userId || !text(row.game, 40) || !text(row.startedAt, 50)
        || !Number.isFinite(Date.parse(row.startedAt))) fail(502, 'Unexpected session record.');
    ids.add(row.id);
    const active = row.endedAt === null;
    if (active ? row.durationMinutes !== null
      : !text(row.endedAt, 50) || !Number.isFinite(Date.parse(row.endedAt))
        || Date.parse(row.endedAt) < Date.parse(row.startedAt)
        || !Number.isSafeInteger(row.durationMinutes) || row.durationMinutes < 0) {
      fail(502, 'Unexpected session timing.');
    }
    return { id: row.id, game: row.game, startedAt: row.startedAt,
      endedAt: row.endedAt, durationMinutes: row.durationMinutes };
  });
  return { limit: SESSION_LIMIT, returned: sessions.length, sessions };
}
async function serviceJson(url, { env, fetchImpl, signal }) {
  const response = await fetchImpl(url, {
    headers: { Accept: 'application/json', 'x-api-key': env.SERVICE_API_KEY || 'tcss460-secret' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
  if (!response.ok) throw new InsightError(response.status === 404 ? 404 : 502, 'Data service request failed.');
  return response.json();
}
// HTTP service boundaries: never read the Player Data Service's database directly.
export async function runTool(name, args, {
  request, env = process.env, fetchImpl = globalThis.fetch, signal = AbortSignal.timeout(35000),
} = {}) {
  if (!request) fail(502, 'Tool execution requires the validated request.');
  validateToolArguments(name, args, request);
  const context = { env, fetchImpl, signal };
  const player = (env.PLAYER_URL || 'http://localhost:4001').replace(/\/+$/, '');
  if (name === 'getPlayerStats') {
    return cleanStats(await serviceJson(player + '/users/' + args.userId + '/stats', context), args.userId);
  }
  if (name === 'getSessions') {
    const query = new URLSearchParams({ userId: String(args.userId), limit: String(SESSION_LIMIT), offset: '0' });
    return cleanSessions(await serviceJson(player + '/sessions?' + query, context), args.userId);
  }
  const external = (env.EXTERNAL_API_URL || 'http://localhost:4003').replace(/\/+$/, '');
  const raw = await serviceJson(external + '/weather?' + new URLSearchParams(args), context);
  const weather = raw?.weatherCurrent;
  if (!text(raw?.location?.name, 100) || !object(weather) || !Number.isFinite(weather.temperature_2m)
      || ![0, 1].includes(weather.is_day) || !Number.isInteger(weather.weather_code)) {
    fail(502, 'Unexpected weather data.');
  }
  const condition = weatherConditions[weather.weather_code]
    ?? 'conditions unavailable (weather code ' + weather.weather_code + ')';
  return { city: raw.location.name, temperatureC: weather.temperature_2m,
    isDay: weather.is_day === 1, weatherCode: weather.weather_code, condition,
    note: raw.location.name + ': ' + weather.temperature_2m + '°C; '
      + (weather.is_day === 1 ? 'daytime' : 'nighttime') + '; ' + condition + '.',
  };
}
