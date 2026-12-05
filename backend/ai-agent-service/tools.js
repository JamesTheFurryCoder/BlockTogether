// Read-only definitions sent to Groq. Names and arguments match handlers.js.
export const tools = [
  {
    type: 'function',
    function: {
      name: 'list_players',
      description: 'List players and their numeric IDs. Use this to find a player by username; do not guess IDs.',
      parameters: { type: 'object', properties: {}, required: [], additionalProperties: false }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_player_stats',
      description: 'Get all gameplay statistics for one player: sessions, playtime, building and movement counts, minigame achievements, deaths, and break reminders.',
      parameters: {
        type: 'object',
        properties: {
          userId: { type: 'integer', minimum: 1, description: 'The numeric player ID returned by the gateway.' }
        },
        required: ['userId'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_all_player_stats',
      description: 'Get full gameplay statistics for every player. Use only when the user asks about all players or to compare players.',
      parameters: { type: 'object', properties: {}, required: [], additionalProperties: false }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_weather',
      description: 'Get current weather and hourly and daily forecasts for a city through the gateway weather API. State and country can disambiguate cities.',
      parameters: {
        type: 'object',
        properties: {
          city: { type: 'string', minLength: 1, description: 'City name, for example Tacoma.' },
          state: { type: 'string', description: 'Optional state or region, for example Washington.' },
          country: { type: 'string', description: 'Optional country name or two-letter code, for example US.' }
        },
        required: ['city'],
        additionalProperties: false
      }
    }
  }
];
