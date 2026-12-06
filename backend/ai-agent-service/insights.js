// HTTP input/output contracts. The route passes identifiers to the agent, not records.
export class InsightError extends Error {
  constructor(status, message, retryAfterSeconds) {
    super(message);
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
export const fail = (status, message) => { throw new InsightError(status, message); };
export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const limits = { summary: 1200, note: 600, item: 400, minItems: 1, maxItems: 4 };
export const OUTPUT_RULES = 'Return exactly summary, highlights, recommendations, sessionNote and weatherNote. '
  + `summary must be nonblank text of at most ${limits.summary} characters. `
  + `highlights and recommendations must EACH contain ${limits.minItems}-${limits.maxItems} nonblank strings, each at most ${limits.item} characters. `
  + `sessionNote and weatherNote must EACH be nonblank text of at most ${limits.note} characters. `
  + 'All five fields are mandatory, including recommendations. Never return empty arrays, empty strings, null or extra fields. '
  + 'When the data shows no completed sessions or gameplay yet, describe that honestly and suggest a small first gameplay goal. '
  + 'When recentSessions.returned is zero, sessionNote must say no sessions are recorded yet. '
  + 'Describe recent sessions separately from all-time totals. Copy weather.note exactly into weatherNote. '
  + 'If weather is unavailable, say so in weatherNote.';
const stringSchema = (description, max) => ({ type: 'string', description: `${description} Required nonblank text; at most ${max} characters.` });
const listSchema = description => ({ type: 'array',
  description: `${description} Required: ${limits.minItems}-${limits.maxItems} items; never an empty array.`,
  items: stringSchema('One plain-text item.', limits.item),
});
export const outputSchema = {
  type: 'object', additionalProperties: false,
  required: ['summary', 'highlights', 'recommendations', 'sessionNote', 'weatherNote'],
  properties: {
    summary: stringSchema('Summarize only the retrieved gameplay data.', limits.summary),
    highlights: listSchema('Give factual highlights; explicitly describe the lack of activity when there is none.'),
    recommendations: listSchema('Give practical gameplay suggestions; for a new player, suggest a small first goal.'),
    sessionNote: stringSchema('Describe the recent session sample or explicitly state that no sessions are recorded.', limits.note),
    weatherNote: stringSchema('Copy the retrieved weather.note exactly or explicitly state that weather is unavailable.', limits.note),
  },
};
export function validateOutput(value) {
  const keys = outputSchema.required;
  const issues = [];
  if (!object(value)) issues.push('Result must be an object.');
  else {
    if (Object.keys(value).some(key => !keys.includes(key))) issues.push('Result must not contain extra fields.');
    for (const key of keys) if (!Object.hasOwn(value, key)) issues.push(key + ' is required.');
    for (const [key, max] of [['summary', limits.summary], ['sessionNote', limits.note], ['weatherNote', limits.note]]) {
      if (!text(value[key], max)) issues.push(`${key} must be nonblank text of at most ${max} characters.`);
    }
    for (const key of ['highlights', 'recommendations']) {
      if (!Array.isArray(value[key])) issues.push(key + ' must be an array of strings.');
      else {
        if (value[key].length < limits.minItems || value[key].length > limits.maxItems) {
          issues.push(`${key} must contain ${limits.minItems}-${limits.maxItems} items; received ${value[key].length}.`);
        }
        value[key].slice(0, limits.maxItems).forEach((item, index) => {
          if (!text(item, limits.item)) issues.push(`${key}[${index}] must be nonblank text of at most ${limits.item} characters.`);
        });
      }
    }
  }
  if (issues.length) {
    const error = new InsightError(502, 'The AI returned an unexpected result. Please try again.');
    // Only fixed field names, rules and item counts; never model text or unknown field names.
    error.validationIssues = issues;
    throw error;
  }
  return value;
}
export function validateRequest(body) {
  if (!object(body)) fail(400, 'Send a JSON object with userId and optional location and question.');
  if (Object.hasOwn(body, 'stats')) fail(400, 'Do not supply stats. Send userId so the tools can retrieve real records.');
  if (Object.keys(body).some(k => !['userId', 'city', 'state', 'country', 'question'].includes(k))) {
    fail(400, 'Unsupported insight request fields.');
  }
  if (!Number.isSafeInteger(body.userId) || body.userId <= 0) fail(400, 'userId must be a positive integer.');
  const request = { userId: body.userId, city: body.city === undefined ? 'Tacoma' : body.city };
  for (const key of ['city', 'state', 'country', 'question']) {
    const value = key === 'city' ? request.city : body[key];
    if (value !== undefined) {
      const max = key === 'question' ? 1000 : 100;
      if (!text(value, max)) fail(400, key + ' must be a nonempty string of at most ' + max + ' characters.');
      request[key] = value.trim();
    }
  }
  return request;
}
// Compatibility for code importing the first implementation's entry point.
// Both entry points run the same bounded agent; neither accepts preloaded stats.
export async function generateInsights(request, options) {
  const { runAgent } = await import('./agent.js');
  return runAgent(request, options);
}
