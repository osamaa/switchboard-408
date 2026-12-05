import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import fastifyFormbody from '@fastify/formbody';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import twilio from 'twilio';
import { buildVoiceString, config, getPublicHttpUrl, getPublicWsUrl } from './config.js';
import {
  getActiveCallers,
  getLeaderboard,
  getOrCreateCaller,
  resetCallerCase,
} from './db.js';
import { SwitchboardSession, buildPublicSnapshot, liveBus } from './relay.js';
import { CASE_TITLE, CHARACTERS, CLUE_CATALOG } from './story.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, '..', 'public');

const app = Fastify({
  logger: { level: process.env.LOG_LEVEL || 'info' },
  trustProxy: true,
});

await app.register(fastifyFormbody);
await app.register(fastifyWebsocket);
await app.register(fastifyStatic, {
  root: publicDir,
  prefix: '/',
});

// Active simulator sessions keyed by callerId
const simSessions = new Map();
// Simple in-memory outbound callback rate limiter (max 3/hour/IP per Twilio Anti-Fraud guide)
const outboundRateMap = new Map();

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function verifyTwilioWebhook(request) {
  if (!config.twilio.validateSignature || !config.twilio.authToken) return true;
  const sig = request.headers['x-twilio-signature'];
  if (!sig) return false;
  const url = `${getPublicHttpUrl(request)}${request.url}`;
  const params = request.method === 'POST' ? request.body || {} : {};
  return twilio.validateRequest(config.twilio.authToken, sig, url, params);
}

function verifyTwilioWsHandshake(request) {
  if (!config.twilio.validateSignature || !config.twilio.authToken) return true;
  const sig = request.headers['x-twilio-signature'];
  if (!sig) return false;
  const url = `${getPublicWsUrl(request)}`;
  return twilio.validateRequest(config.twilio.authToken, sig, url, {});
}

function buildConversationRelayTwiml(request, { callerId = '' } = {}) {
  const wsUrl = getPublicWsUrl(request);
  const httpBase = getPublicHttpUrl(request);
  const caller = callerId ? getOrCreateCaller(callerId) : null;
  const margeVoice = buildVoiceString('0', caller?.composure?.['0'] ?? 92);
  const greeting = caller
    ? CHARACTERS['0'].pickupGreeting({ ...caller, callCount: caller.callCount + 1 })
    : CHARACTERS['0'].pickupGreeting({ callCount: 1, solved: false, clues: [] });

  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="${escapeXml(httpBase + '/voice/action')}">
    <ConversationRelay
      url="${escapeXml(wsUrl)}"
      welcomeGreeting="${escapeXml(greeting)}"
      welcomeGreetingInterruptible="any"
      language="en-US"
      ttsProvider="ElevenLabs"
      voice="${escapeXml(margeVoice)}"
      transcriptionProvider="Deepgram"
      speechModel="nova-3-general"
      hints="${escapeXml(CHARACTERS['0'].hints)}"
      turnDetection="true"
      dtmfDetection="true"
      interruptible="any"
      applicationReconnect="true"
      elevenlabsTextNormalization="on"
      events="config-updated">
      <Parameter name="callerId" value="${escapeXml(callerId || '')}" />
      <Parameter name="dynamicGreeting" value="false" />
      <Failover>
        <Language code="en-US" ttsProvider="google" voice="en-US-Neural2-F" transcriptionProvider="google" speechModel="telephony" />
      </Failover>
    </ConversationRelay>
  </Connect>
</Response>`;
}

// Health check
app.get('/health', async () => ({
  ok: true,
  app: 'Switchboard 408',
  caseTitle: CASE_TITLE,
  llmConfigured: Boolean(config.llm.apiKey),
  llmModel: config.llm.model,
  twilioPhoneConfigured: Boolean(config.twilio.phoneNumber),
  voiceSdkReady: Boolean(
    config.twilio.accountSid &&
      config.twilio.apiKey &&
      config.twilio.apiSecret &&
      config.twilio.twimlAppSid
  ),
}));

// Public frontend bootstrap config (never exposes secrets)
app.get('/api/config', async (request) => ({
  caseTitle: CASE_TITLE,
  phoneNumber: config.twilio.phoneNumber || null,
  voiceSdkReady: Boolean(
    config.twilio.accountSid &&
      config.twilio.apiKey &&
      config.twilio.apiSecret &&
      config.twilio.twimlAppSid
  ),
  outboundCallbackReady: Boolean(
    config.twilio.enableOutboundCallback &&
      config.twilio.accountSid &&
      config.twilio.authToken &&
      config.twilio.phoneNumber
  ),
  llmModel: config.llm.model,
  wsUrl: getPublicWsUrl(request),
  characters: Object.values(CHARACTERS).map((c) => ({
    ext: c.ext,
    name: c.name,
    shortName: c.shortName,
    role: c.role,
    room: c.room,
    accentLabel: c.accentLabel,
    voiceId: config.voices[c.ext].id,
  })),
  clueCatalog: Object.values(CLUE_CATALOG),
}));

// Twilio Voice webhook (handles both inbound PSTN calls AND browser Voice JS SDK calls)
app.all('/voice', async (request, reply) => {
  if (!verifyTwilioWebhook(request)) {
    return reply.code(403).send({ error: 'Invalid Twilio signature' });
  }
  const params = request.method === 'POST' ? request.body || {} : request.query || {};
  const rawFrom = params.Caller || params.From || params.callerId || '';
  const callerId = rawFrom.startsWith('client:') ? `web:${rawFrom.slice(7)}` : rawFrom;
  const xml = buildConversationRelayTwiml(request, { callerId });
  reply.header('Content-Type', 'text/xml; charset=utf-8').send(xml);
});

// Twilio <Connect action> callback when ConversationRelay ends
app.post('/voice/action', async (request, reply) => {
  if (!verifyTwilioWebhook(request)) {
    return reply.code(403).send({ error: 'Invalid Twilio signature' });
  }
  const handoffData = request.body?.HandoffData;
  if (handoffData) {
    app.log.info({ handoffData }, 'ConversationRelay ended with handoffData');
  }
  reply.header('Content-Type', 'text/xml; charset=utf-8').send('<Response><Hangup/></Response>');
});

// Twilio Conversation Relay WebSocket endpoint
app.get('/ws', { websocket: true }, (socket, request) => {
  if (!verifyTwilioWsHandshake(request)) {
    socket.close(1008, 'Invalid Twilio signature');
    return;
  }

  const session = new SwitchboardSession({
    socket,
    publicBaseUrl: getPublicHttpUrl(request),
    isSimulator: false,
  });

  socket.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    try {
      switch (msg.type) {
        case 'setup':
          await session.handleSetup(msg);
          break;
        case 'prompt':
          if (msg.last !== false) {
            session.enqueuePrompt(msg.voicePrompt, { lang: msg.lang });
          }
          break;
        case 'interrupt':
          session.handleInterrupt(msg);
          break;
        case 'dtmf':
          session.enqueueDtmf(msg.digit);
          break;
        case 'info':
          session.handleInfo(msg);
          break;
        case 'error':
          session.handleError(msg);
          break;
        default:
          break;
      }
    } catch (err) {
      app.log.error({ err, type: msg?.type }, 'Error processing ConversationRelay message');
    }
  });

  socket.on('close', () => {
    if (session.activeAbort) session.activeAbort.abort();
  });
});

// Mint short-lived Twilio Voice JavaScript SDK token for 1-click browser calling
app.post('/api/token', async (request, reply) => {
  if (
    !config.twilio.accountSid ||
    !config.twilio.apiKey ||
    !config.twilio.apiSecret ||
    !config.twilio.twimlAppSid
  ) {
    return reply.code(503).send({ error: 'Twilio Voice JS SDK credentials not configured yet' });
  }

  const requestedId = String(request.body?.identity || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
  const identity = requestedId || `detective_${Math.random().toString(36).slice(2, 8)}`;

  const AccessToken = twilio.jwt.AccessToken;
  const VoiceGrant = AccessToken.VoiceGrant;

  const grant = new VoiceGrant({
    outgoingApplicationSid: config.twilio.twimlAppSid,
    incomingAllow: false,
  });

  const token = new AccessToken(
    config.twilio.accountSid,
    config.twilio.apiKey,
    config.twilio.apiSecret,
    { identity, ttl: 1800 }
  );
  token.addGrant(grant);

  return { token: token.toJwt(), identity, callerId: `web:${identity}` };
});

// Optional rate-limited outbound callback trigger (US/CA E.164 only, max 3/hour/IP)
app.post('/api/call-me', async (request, reply) => {
  if (
    !config.twilio.enableOutboundCallback ||
    !config.twilio.accountSid ||
    !config.twilio.authToken ||
    !config.twilio.phoneNumber
  ) {
    return reply.code(503).send({ error: 'Outbound callback is disabled on this deployment' });
  }

  const to = String(request.body?.phoneNumber || '').trim();
  if (!/^\+1[2-9]\d{9}$/.test(to)) {
    return reply.code(400).send({ error: 'Enter a valid US/Canada number in +1XXXXXXXXXX format (anti-fraud restriction).' });
  }

  const ip = request.ip || 'unknown';
  const now = Date.now();
  const recent = (outboundRateMap.get(ip) || []).filter((ts) => now - ts < 3600_000);
  if (recent.length >= 3) {
    return reply.code(429).send({ error: 'Rate limit reached (max 3 outbound test calls per hour).' });
  }
  recent.push(now);
  outboundRateMap.set(ip, recent);

  const client = twilio(config.twilio.accountSid, config.twilio.authToken);
  const call = await client.calls.create({
    to,
    from: config.twilio.phoneNumber,
    url: `${getPublicHttpUrl(request)}/voice?callerId=${encodeURIComponent(to)}`,
  });

  return { ok: true, callSid: call.sid, callerId: to };
});

// Real-time Server-Sent Events stream for the Switchboard & Evidence Board UI
app.get('/api/events', (request, reply) => {
  const watchCallerId = request.query?.callerId || '*';

  reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const send = (evt) => {
    reply.raw.write(`data: ${JSON.stringify(evt)}\n\n`);
  };

  if (watchCallerId !== '*') {
    send({ callerId: watchCallerId, type: 'snapshot', payload: buildPublicSnapshot(watchCallerId) });
  }

  const onEvent = (evt) => {
    if (watchCallerId === '*' || evt.callerId === watchCallerId) {
      send(evt);
    }
  };

  const heartbeat = setInterval(() => {
    reply.raw.write(': keepalive\n\n');
  }, 20000);

  liveBus.on('event', onEvent);
  request.raw.on('close', () => {
    clearInterval(heartbeat);
    liveBus.off('event', onEvent);
  });
});

// State, Reset, Callers, Leaderboard
app.get('/api/state/:callerId', async (request) => {
  return buildPublicSnapshot(decodeURIComponent(request.params.callerId));
});

app.post('/api/reset/:callerId', async (request) => {
  const callerId = decodeURIComponent(request.params.callerId);
  resetCallerCase(callerId);
  simSessions.delete(callerId);
  const snap = buildPublicSnapshot(callerId);
  liveBus.emit('event', { callerId, type: 'snapshot', payload: snap, ts: new Date().toISOString() });
  return snap;
});

app.get('/api/leaderboard', async () => ({ leaderboard: getLeaderboard(12) }));
app.get('/api/callers', async () => ({ callers: getActiveCallers(12) }));

// Interactive Browser Simulator (runs the exact same SwitchboardSession + Conversation Relay frames + LLM + SQLite!)
function getOrCreateSimSession(callerId, request) {
  let s = simSessions.get(callerId);
  if (!s) {
    s = new SwitchboardSession({
      socket: null,
      callerId,
      callSid: `SIM_${Date.now()}`,
      publicBaseUrl: getPublicHttpUrl(request),
      isSimulator: true,
    });
    simSessions.set(callerId, s);
  }
  return s;
}

app.post('/api/sim/start', async (request) => {
  const callerId = String(request.body?.callerId || `sim:${Math.random().toString(36).slice(2, 8)}`);
  const s = new SwitchboardSession({
    socket: null,
    callerId,
    callSid: `SIM_${Date.now()}`,
    publicBaseUrl: getPublicHttpUrl(request),
    isSimulator: true,
  });
  simSessions.set(callerId, s);
  await s.handleSetup({
    type: 'setup',
    callSid: s.callSid,
    from: callerId,
    to: config.twilio.phoneNumber || '+15550199408',
    callType: 'SIMULATOR',
    customParameters: { callerId, dynamicGreeting: 'true' },
  });
  return buildPublicSnapshot(callerId);
});

app.post('/api/sim/message', async (request, reply) => {
  const callerId = String(request.body?.callerId || '').trim();
  const text = String(request.body?.text || '').trim();
  if (!callerId || !text) return reply.code(400).send({ error: 'callerId and text required' });
  const s = getOrCreateSimSession(callerId, request);
  const res = await s.enqueuePrompt(text, { lang: 'en-US' });
  return { result: res, snapshot: buildPublicSnapshot(callerId) };
});

app.post('/api/sim/dtmf', async (request, reply) => {
  const callerId = String(request.body?.callerId || '').trim();
  const digit = String(request.body?.digit || '').trim();
  if (!callerId || !digit) return reply.code(400).send({ error: 'callerId and digit required' });
  const s = getOrCreateSimSession(callerId, request);
  const res = await s.enqueueDtmf(digit);
  return { result: res, snapshot: buildPublicSnapshot(callerId) };
});

app.post('/api/sim/interrupt', async (request, reply) => {
  const callerId = String(request.body?.callerId || '').trim();
  const partial = String(request.body?.utteranceUntilInterrupt || 'Look, I already told you I was nowhere near—');
  if (!callerId) return reply.code(400).send({ error: 'callerId required' });
  const s = getOrCreateSimSession(callerId, request);
  s.handleInterrupt({
    type: 'interrupt',
    utteranceUntilInterrupt: partial,
    durationUntilInterruptMs: 620,
  });
  return { ok: true, snapshot: buildPublicSnapshot(callerId) };
});

// Start server
const start = async () => {
  try {
    await app.listen({ port: config.port, host: config.host });
    app.log.info(`Switchboard 408 live on http://${config.host}:${config.port}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
};

start();
