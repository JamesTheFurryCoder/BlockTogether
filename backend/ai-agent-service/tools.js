// Activity 9a layout: schemas describe the actions; handlers execute the HTTP calls.
export const MAX_STEPS = 5;
export const MAX_TOOL_CALLS = 5;
export const SESSION_LIMIT = 10;
export const REQUIRED_TOOLS = ['getPlayerStats', 'getSessions', 'getWeather'];
const tool = (name, description, properties, required) => ({ type: 'function', function: {
  name, description, parameters: { type: 'object', properties, required, additionalProperties: false },
} });
const userId = { type: 'integer', minimum: 1, description: 'Use the exact userId supplied in the request.' };
export const tools = [
  tool('getPlayerStats', 'Read the requested player’s aggregate gameplay statistics from the Player Data Service.',
    { userId }, ['userId']),
  tool('getSessions', 'Read up to 10 recent sessions for this player from the Player Data Service. Includes active sessions; this is a sample, not all-time totals.',
    { userId }, ['userId']),
  tool('getWeather', 'Read current weather from the External API Service. Copy the exact supplied city and any supplied state and country.',
    { city: { type: 'string', minLength: 1 }, state: { type: 'string' }, country: { type: 'string' } }, ['city']),
];
export function weatherArguments(request) {
  return Object.fromEntries(['city', 'state', 'country'].filter(k => request[k] !== undefined).map(k => [k, request[k]]));
}
