import 'dotenv/config';

const stripTrailingSlash = (s) => (s || '').replace(/\/+$/, '');

export const config = {
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || '0.0.0.0',
  publicBaseUrl: stripTrailingSlash(process.env.PUBLIC_BASE_URL || 'http://localhost:3000'),
  dataDir: process.env.DATA_DIR || './data',

  llm: {
    apiKey: process.env.LLM_API_KEY || process.env.GEMINI_API_KEY || process.env.OPENROUTER_API_KEY || '',
    baseUrl: stripTrailingSlash(
      process.env.LLM_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai'
    ),
    model: process.env.LLM_MODEL || 'gemini-3.5-flash',
    reasoningEffort: process.env.LLM_REASONING_EFFORT ?? 'none',
    maxTokens: Number(process.env.LLM_MAX_TOKENS || 180),
  },

  twilio: {
    accountSid: process.env.TWILIO_ACCOUNT_SID || '',
    authToken: process.env.TWILIO_AUTH_TOKEN || '',
    phoneNumber: process.env.TWILIO_PHONE_NUMBER || '',
    apiKey: process.env.TWILIO_API_KEY || '',
    apiSecret: process.env.TWILIO_API_SECRET || '',
    twimlAppSid: process.env.TWILIO_TWIML_APP_SID || '',
    validateSignature: (process.env.VALIDATE_TWILIO_SIGNATURE || 'false').toLowerCase() === 'true',
    enableOutboundCallback: (process.env.ENABLE_OUTBOUND_CALLBACK || 'false').toLowerCase() === 'true',
  },

  elevenlabsModel: process.env.ELEVENLABS_MODEL || 'v4',

  voices: {
    '0': {
      id: process.env.VOICE_MARGE || 'XrExE9yKIg1WjnnlVkGX',
      stabilityCalm: 0.44,
      stabilityRattled: 0.36,
      stabilityCracked: 0.30,
      similarity: 0.80,
    },
    '1': {
      id: process.env.VOICE_VIKTOR || 'Fahco4VZzobUeiPqni1S',
      stabilityCalm: 0.48,
      stabilityRattled: 0.32,
      stabilityCracked: 0.24,
      similarity: 0.80,
    },
    '2': {
      id: process.env.VOICE_NADIA || 'ZF6FPAbjXT4488VcRRnw',
      stabilityCalm: 0.50,
      stabilityRattled: 0.34,
      stabilityCracked: 0.22,
      similarity: 0.80,
    },
    '3': {
      id: process.env.VOICE_RAY || 'UgBBYS2sOqTuMpoF3BR0',
      stabilityCalm: 0.46,
      stabilityRattled: 0.36,
      stabilityCracked: 0.28,
      similarity: 0.80,
    },
  },
};

/**
 * Build Twilio Conversation Relay ElevenLabs v4 voice string:
 * Format: <VOICE_ID>-<model>-<stability>_<similarity>
 */
export function buildVoiceString(extension, composure = 100) {
  const v = config.voices[extension] || config.voices['0'];
  let stability = v.stabilityCalm;
  if (composure < 35) stability = v.stabilityCracked;
  else if (composure < 68) stability = v.stabilityRattled;
  return `${v.id}-${config.elevenlabsModel}-${stability.toFixed(2)}_${v.similarity.toFixed(2)}`;
}

export function getPublicWsUrl(request) {
  const base = config.publicBaseUrl;
  if (base && !base.includes('localhost')) {
    return base.replace(/^http/i, 'ws') + '/ws';
  }
  const proto = request?.headers?.['x-forwarded-proto'] === 'https' ? 'wss' : 'ws';
  const host = request?.headers?.['x-forwarded-host'] || request?.headers?.host || `localhost:${config.port}`;
  return `${proto}://${host}/ws`;
}

export function getPublicHttpUrl(request) {
  const base = config.publicBaseUrl;
  if (base && !base.includes('localhost')) {
    return base;
  }
  const proto = request?.headers?.['x-forwarded-proto'] || 'http';
  const host = request?.headers?.['x-forwarded-host'] || request?.headers?.host || `localhost:${config.port}`;
  return `${proto}://${host}`;
}
