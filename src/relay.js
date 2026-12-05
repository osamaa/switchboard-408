import { EventEmitter } from 'node:events';
import { buildVoiceString, config } from './config.js';
import {
  addClue,
  addGossip,
  appendMessage,
  getOrCreateCaller,
  getRecentMessages,
  getRecentTelemetry,
  logTelemetry,
  recordAccusation,
  recordInterruption,
  resetCallerCase,
  setActiveExtension,
  startNewCall,
  updateComposure,
} from './db.js';
import { streamChatCompletion } from './llm.js';
import { CHARACTERS, CLUE_CATALOG, buildSystemPrompt } from './story.js';

export const liveBus = new EventEmitter();
liveBus.setMaxListeners(200);

function stabilityTier(composure) {
  if (composure < 35) return 'cracked';
  if (composure < 68) return 'rattled';
  return 'calm';
}

export function buildPublicSnapshot(callerId) {
  const caller = getOrCreateCaller(callerId);
  return {
    caller,
    transcript: getRecentMessages(caller.callerId, null, 40),
    telemetry: getRecentTelemetry(caller.callerId, 30),
    characters: Object.values(CHARACTERS).map((c) => ({
      ext: c.ext,
      name: c.name,
      shortName: c.shortName,
      role: c.role,
      room: c.room,
      accentLabel: c.accentLabel,
      composure: caller.composure[c.ext] ?? c.initialComposure,
      voiceString: buildVoiceString(c.ext, caller.composure[c.ext] ?? c.initialComposure),
    })),
    totalClues: Object.keys(CLUE_CATALOG).length,
  };
}

export class SwitchboardSession {
  constructor({ socket = null, callerId = null, callSid = null, publicBaseUrl = config.publicBaseUrl, isSimulator = false }) {
    this.socket = socket;
    this.callerId = callerId;
    this.callSid = callSid || `SIM_${Date.now()}`;
    this.publicBaseUrl = publicBaseUrl.replace(/\/+$/, '');
    this.isSimulator = isSimulator;
    this.startedAt = Date.now();
    this.activeAbort = null;
    this.activeExtension = '0';
    this.pendingInterruptContext = '';
    this.lastVoiceByExt = {};
    this.turnQueue = Promise.resolve();
  }

  emitLive(type, payload) {
    if (!this.callerId) return;
    liveBus.emit('event', {
      callerId: this.callerId,
      type,
      payload,
      ts: new Date().toISOString(),
    });
  }

  sendToTwilio(msg) {
    if (this.callerId) {
      logTelemetry(this.callerId, this.callSid, 'outbound', msg.type, msg);
      this.emitLive('telemetry', { direction: 'outbound', eventType: msg.type, payload: msg });
    }
    if (this.socket && this.socket.readyState === 1) {
      this.socket.send(JSON.stringify(msg));
    }
  }

  playSfx(filename, interruptible = true) {
    const source = `${this.publicBaseUrl}/sfx/${filename}`;
    this.sendToTwilio({
      type: 'play',
      source,
      loop: 1,
      interruptible,
      preemptible: false,
    });
    this.emitLive('sfx', { filename, source });
  }

  sendVoiceConfig(ext, composure) {
    const char = CHARACTERS[ext] || CHARACTERS['0'];
    const voice = buildVoiceString(ext, composure);
    this.lastVoiceByExt[ext] = voice;
    this.sendToTwilio({
      type: 'config',
      language: {
        code: 'en-US',
        ttsProvider: 'ElevenLabs',
        voice,
        hints: char.hints,
      },
    });
    return voice;
  }

  sendSpokenText(text, { interruptible = true } = {}) {
    if (!text) return;
    this.sendToTwilio({
      type: 'text',
      token: text,
      last: true,
      interruptible,
      preemptible: false,
    });
  }

  broadcastSnapshot() {
    if (!this.callerId) return;
    this.emitLive('snapshot', buildPublicSnapshot(this.callerId));
  }

  async handleSetup(msg) {
    const rawCaller =
      msg.customParameters?.callerId ||
      (msg.from && !String(msg.from).startsWith('client:') ? msg.from : null) ||
      msg.from ||
      `call:${msg.callSid}`;

    this.callerId = rawCaller;
    this.callSid = msg.callSid || this.callSid;

    logTelemetry(this.callerId, this.callSid, 'inbound', 'setup', {
      callSid: this.callSid,
      from: msg.from,
      to: msg.to,
      connectionType: msg.connectionType || 'initial',
      callType: msg.callType || 'PSTN',
    });
    this.emitLive('telemetry', {
      direction: 'inbound',
      eventType: 'setup',
      payload: {
        callSid: this.callSid,
        from: msg.from,
        connectionType: msg.connectionType || 'initial',
      },
    });

    if (msg.connectionType === 'reconnect') {
      const caller = getOrCreateCaller(this.callerId);
      this.activeExtension = caller.activeExtension || '0';
      this.sendVoiceConfig(this.activeExtension, caller.composure[this.activeExtension] ?? 85);
      this.broadcastSnapshot();
      return;
    }

    const caller = startNewCall(this.callerId, this.callSid);
    this.activeExtension = '0';
    this.lastVoiceByExt['0'] = buildVoiceString('0', caller.composure['0'] ?? 92);

    // On browser/PSTN initial connect, if welcomeGreeting wasn't spoken by TwiML (or for returning callers / simulator), speak dynamic pickup
    if (this.isSimulator || msg.customParameters?.dynamicGreeting === 'true') {
      const greeting = CHARACTERS['0'].pickupGreeting(caller);
      this.playSfx('patch-click.mp3', false);
      this.sendSpokenText(greeting, { interruptible: true });
      appendMessage(this.callerId, this.callSid, '0', 'assistant', greeting, false);
    }

    this.broadcastSnapshot();
  }

  handleInterrupt(msg) {
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
    const partial = (msg.utteranceUntilInterrupt || '').trim();
    const durationMs = msg.durationUntilInterruptMs || 0;

    if (this.callerId) {
      logTelemetry(this.callerId, this.callSid, 'inbound', 'interrupt', {
        utteranceUntilInterrupt: partial,
        durationUntilInterruptMs: durationMs,
        extension: this.activeExtension,
      });
      this.emitLive('telemetry', {
        direction: 'inbound',
        eventType: 'interrupt',
        payload: { utteranceUntilInterrupt: partial, durationUntilInterruptMs: durationMs },
      });

      recordInterruption(this.callerId);

      // Interruption psychology: cutting off a suspect (Viktor or Nadia) mid-excuse rattles them!
      if (this.activeExtension === '1' || this.activeExtension === '2') {
        const { prev, next } = updateComposure(this.callerId, this.activeExtension, -8);
        if (stabilityTier(prev) !== stabilityTier(next)) {
          this.sendVoiceConfig(this.activeExtension, next);
        }
        addGossip(
          this.callerId,
          `Caller cut off ${CHARACTERS[this.activeExtension].shortName} mid-sentence — they sounded rattled.`
        );
      }

      if (partial) {
        appendMessage(this.callerId, this.callSid, this.activeExtension, 'assistant', `${partial}— [interrupted]`, true);
      }

      this.pendingInterruptContext = partial
        ? `The caller just INTERRUPTED you mid-sentence right after you said: "${partial}". React naturally in character (flustered if suspect, unfazed if Marge/Ray) and answer what they just jumped in with.`
        : `The caller just interrupted you while you were speaking. React briefly and naturally to what they say next.`;

      this.broadcastSnapshot();
    }
  }

  handleInfo(msg) {
    if (!this.callerId) return;
    logTelemetry(this.callerId, this.callSid, 'inbound', 'info', msg);
    this.emitLive('telemetry', { direction: 'inbound', eventType: 'info', payload: msg });
  }

  handleError(msg) {
    if (!this.callerId) return;
    logTelemetry(this.callerId, this.callSid, 'inbound', 'error', msg);
    this.emitLive('telemetry', { direction: 'inbound', eventType: 'error', payload: msg });
  }

  async switchExtension(targetExt, { playClick = true, customIntro = null } = {}) {
    if (!CHARACTERS[targetExt]) return;
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }

    const prevExt = this.activeExtension;
    this.activeExtension = targetExt;
    const caller = setActiveExtension(this.callerId, targetExt, prevExt !== targetExt);
    const char = CHARACTERS[targetExt];
    const composure = caller.composure[targetExt] ?? char.initialComposure;

    // 1. Diegetic switchboard plug click
    if (playClick) {
      this.playSfx('patch-click.mp3', false);
    }

    // 2. Twilio Conversation Relay live mid-call voice + STT hints switch via `config` (NO call drop!)
    this.sendVoiceConfig(targetExt, composure);

    // 3. Room ring or security intercom buzz
    if (targetExt !== '0') {
      this.playSfx(char.patchSfx, true);
    }

    // 4. New character picks up immediately in their new ElevenLabs v4 voice
    const greeting = customIntro || char.quickSwitchGreeting(caller);
    this.sendSpokenText(greeting, { interruptible: true });
    appendMessage(this.callerId, this.callSid, targetExt, 'assistant', greeting, false);

    this.pendingInterruptContext = '';
    this.broadcastSnapshot();
    return { extension: targetExt, greeting, voice: this.lastVoiceByExt[targetExt] };
  }

  enqueueDtmf(digit) {
    this.turnQueue = this.turnQueue.then(() => this.handleDtmf(digit)).catch((err) => {
      console.error('[dtmf error]', err);
    });
    return this.turnQueue;
  }

  async handleDtmf(digit) {
    const d = String(digit || '').trim();
    if (!d || !this.callerId) return null;

    logTelemetry(this.callerId, this.callSid, 'inbound', 'dtmf', { digit: d });
    this.emitLive('telemetry', { direction: 'inbound', eventType: 'dtmf', payload: { digit: d } });

    if (['0', '1', '2', '3'].includes(d)) {
      return this.switchExtension(d);
    }

    const caller = getOrCreateCaller(this.callerId);

    if (d === '*') {
      // Replay clue board summary
      const recap =
        caller.clues.length === 0
          ? `You don't have any hard clues pinned yet. Try calling Security on extension three for the room four oh eight door logs, or Viktor on extension one.`
          : `Here's what you've pinned so far: ${caller.clues.map((c) => c.title).join('. ')}. Press pound whenever you're ready to accuse the thief.`;
      this.sendSpokenText(recap, { interruptible: true });
      appendMessage(this.callerId, this.callSid, this.activeExtension, 'assistant', recap, false);
      this.broadcastSnapshot();
      return { action: 'recap', text: recap };
    }

    if (d === '#') {
      // Jump to Marge in formal accusation mode
      return this.switchExtension('0', {
        customIntro: `[clears throat] Alright detective, I'm recording this line for the precinct. You've pinned ${caller.clues.length} of four clues. Give me a name: who drugged Arthur Vance and took the Vermeer?`,
      });
    }

    if (d === '9') {
      const fresh = resetCallerCase(this.callerId);
      this.activeExtension = '0';
      this.sendVoiceConfig('0', fresh.composure['0']);
      this.playSfx('patch-click.mp3', false);
      const resetMsg = `[sighs] Fresh slate, two fourteen A M all over again. Arthur Vance is out cold in four oh eight and the Vermeer is gone. Who do you want first?`;
      this.sendSpokenText(resetMsg, { interruptible: true });
      appendMessage(this.callerId, this.callSid, '0', 'assistant', resetMsg, false);
      this.broadcastSnapshot();
      return { action: 'reset', text: resetMsg };
    }

    return null;
  }

  enqueuePrompt(voicePrompt, meta = {}) {
    this.turnQueue = this.turnQueue.then(() => this.handlePrompt(voicePrompt, meta)).catch((err) => {
      console.error('[prompt error]', err);
    });
    return this.turnQueue;
  }

  async handlePrompt(voicePrompt, meta = {}) {
    const userText = String(voicePrompt || '').trim();
    if (!userText || !this.callerId) return null;

    logTelemetry(this.callerId, this.callSid, 'inbound', 'prompt', {
      voicePrompt: userText,
      lang: meta.lang || 'en-US',
      extension: this.activeExtension,
    });
    this.emitLive('telemetry', {
      direction: 'inbound',
      eventType: 'prompt',
      payload: { voicePrompt: userText, lang: meta.lang || 'en-US', extension: this.activeExtension },
    });

    appendMessage(this.callerId, this.callSid, this.activeExtension, 'user', userText, false);
    this.broadcastSnapshot();

    const caller = getOrCreateCaller(this.callerId);
    const ext = this.activeExtension;
    const history = getRecentMessages(this.callerId, ext, 10);

    const systemPrompt = buildSystemPrompt(ext, caller, this.pendingInterruptContext);
    this.pendingInterruptContext = '';

    const llmMessages = [{ role: 'system', content: systemPrompt }];
    for (const h of history) {
      llmMessages.push({
        role: h.role === 'assistant' ? 'assistant' : 'user',
        content: h.content,
      });
    }

    const abortController = new AbortController();
    this.activeAbort = abortController;

    let streamedAnyText = false;
    let result;
    try {
      result = await streamChatCompletion({
        messages: llmMessages,
        signal: abortController.signal,
        onToken: (chunk) => {
          streamedAnyText = true;
          this.sendToTwilio({
            type: 'text',
            token: chunk,
            last: false,
            interruptible: true,
            preemptible: false,
          });
        },
      });
    } catch (err) {
      this.activeAbort = null;
      console.error('[LLM failure]', err);
      const fallback = `[sighs] Static on the line... say that again, detective?`;
      this.sendSpokenText(fallback, { interruptible: true });
      appendMessage(this.callerId, this.callSid, ext, 'assistant', fallback, false);
      this.broadcastSnapshot();
      return { text: fallback, error: err.message };
    }

    if (this.activeAbort === abortController) {
      this.activeAbort = null;
    }

    if (result.aborted) {
      return { aborted: true };
    }

    // Close the spoken token stream if tokens were emitted
    if (streamedAnyText) {
      this.sendToTwilio({
        type: 'text',
        token: '',
        last: true,
        interruptible: true,
        preemptible: false,
      });
      if (result.text) {
        appendMessage(this.callerId, this.callSid, ext, 'assistant', result.text, false);
      }
    }

    // Process tool calls
    let transferTarget = null;
    let accusationResult = null;
    const toolNotes = [];

    for (const tc of result.toolCalls || []) {
      logTelemetry(this.callerId, this.callSid, 'internal', 'tool_call', {
        name: tc.name,
        arguments: tc.arguments,
        ttfbMs: result.ttfbMs,
      });
      this.emitLive('telemetry', {
        direction: 'internal',
        eventType: 'tool_call',
        payload: { name: tc.name, arguments: tc.arguments, ttfbMs: result.ttfbMs },
      });

      if (tc.name === 'record_clue') {
        const catalogClue = CLUE_CATALOG[tc.arguments?.clue_id];
        if (catalogClue) {
          const { added } = addClue(this.callerId, {
            ...catalogClue,
            quote: tc.arguments?.quote || catalogClue.summary,
            sourceExt: ext,
          });
          if (added) {
            addGossip(this.callerId, `Caller uncovered ${catalogClue.shortLabel} on Ext ${ext}.`);
            this.emitLive('clue', catalogClue);
          }
          toolNotes.push(`Pinned clue ${catalogClue.shortLabel}`);
        }
      } else if (tc.name === 'adjust_composure') {
        const delta = Number(tc.arguments?.delta || 0);
        const { prev, next } = updateComposure(this.callerId, ext, delta);
        if (tc.arguments?.gossip_note) {
          addGossip(this.callerId, tc.arguments.gossip_note);
        }
        // Dynamic ElevenLabs v4 voice stability shift when a suspect crosses composure tiers!
        if (stabilityTier(prev) !== stabilityTier(next)) {
          this.sendVoiceConfig(ext, next);
          toolNotes.push(`Voice stability shifted (${prev} -> ${next})`);
        }
      } else if (tc.name === 'transfer_extension') {
        const target = String(tc.arguments?.extension || '');
        if (CHARACTERS[target]) {
          transferTarget = target;
        }
      } else if (tc.name === 'submit_accusation') {
        const accused = String(tc.arguments?.accused || '').toLowerCase();
        const durationSec = Math.round((Date.now() - this.startedAt) / 1000);
        const updatedCaller = getOrCreateCaller(this.callerId);
        const clueCount = updatedCaller.clues.length;
        if (accused === 'nadia') {
          const rank = clueCount >= 3 ? 'Chief Inspector' : clueCount >= 2 ? 'Lead Detective' : 'Lucky Gumshoe';
          recordAccusation(this.callerId, { correct: true, rank, durationSec });
          accusationResult = {
            correct: true,
            rank,
            speech: `[gasp] Case closed! Nadia Laurent used Master Card zero four after sending Ray to the basement on that fake pipe call, and hid the Vermeer in the freight elevator locker. Sirens are pulling up right now, ${rank}. You cracked Room four oh eight with ${clueCount} of four clues pinned!`,
          };
        } else {
          recordAccusation(this.callerId, { correct: false, rank: null, durationSec });
          const wrongName = accused === 'viktor' ? 'Viktor Krol' : accused === 'ray' ? 'Officer Ray' : 'Marge';
          accusationResult = {
            correct: false,
            speech: `[sighs] Hold on, detective... ${wrongName} does not fit the Master Card zero four log. Double-check who brought the tray into four oh eight and who had the spare master key. Press one, two, or three to keep digging!`,
          };
        }
      }
    }

    // If the model emitted ONLY non-transfer tool calls (no spoken text yet), generate a crisp follow-up spoken reply right away
    if (!streamedAnyText && !transferTarget && !accusationResult) {
      const updatedCaller = getOrCreateCaller(this.callerId);
      const followPrompt = buildSystemPrompt(
        ext,
        updatedCaller,
        `You just updated the case state (${toolNotes.join('; ') || 'clue logged'}). Now speak your in-character 1-2 sentence reply directly to the caller without calling tools again.`
      );
      const followMsgs = [{ role: 'system', content: followPrompt }];
      for (const h of getRecentMessages(this.callerId, ext, 8)) {
        followMsgs.push({ role: h.role === 'assistant' ? 'assistant' : 'user', content: h.content });
      }
      const followAbort = new AbortController();
      this.activeAbort = followAbort;
      const followRes = await streamChatCompletion({
        messages: followMsgs,
        tools: [],
        signal: followAbort.signal,
        onToken: (chunk) => {
          this.sendToTwilio({
            type: 'text',
            token: chunk,
            last: false,
            interruptible: true,
            preemptible: false,
          });
        },
      });
      this.activeAbort = null;
      if (!followRes.aborted) {
        this.sendToTwilio({ type: 'text', token: '', last: true, interruptible: true, preemptible: false });
        if (followRes.text) {
          appendMessage(this.callerId, this.callSid, ext, 'assistant', followRes.text, false);
          result.text = followRes.text;
        }
      }
    }

    // Deterministic clue & composure verifier: guarantees the live Evidence Board
    // never misses a spoken revelation even when the LLM streams speech directly for lowest latency.
    const spokenLower = String(result.text || '').toLowerCase();
    const userLower = userText.toLowerCase();
    const ensureClue = (clueId, quote) => {
      const cat = CLUE_CATALOG[clueId];
      if (!cat) return;
      const { added } = addClue(this.callerId, {
        ...cat,
        quote: (quote || cat.summary).slice(0, 140),
        sourceExt: ext,
      });
      if (added) {
        addGossip(this.callerId, `Caller uncovered ${cat.shortLabel} on Ext ${ext}.`);
        logTelemetry(this.callerId, this.callSid, 'internal', 'tool_call', {
          name: 'record_clue',
          arguments: { clue_id: clueId, source: 'live-transcript-verifier' },
          ttfbMs: result.ttfbMs,
        });
        this.emitLive('telemetry', {
          direction: 'internal',
          eventType: 'tool_call',
          payload: { name: 'record_clue', arguments: { clue_id: clueId }, ttfbMs: result.ttfbMs },
        });
        this.emitLive('clue', cat);
      }
    };

    if (ext === '3' && /master\s*card|keycard|door\s*log/.test(spokenLower) && /04|zero four|one forty[- ]?seven|1:47|nadia/.test(spokenLower)) {
      ensureClue('clue_keycard_log', result.text);
    }
    if ((ext === '3' || ext === '0') && /pipe|decoy|fake|service\s*(alcove|phone)|sub[- ]?basement/.test(spokenLower)) {
      ensureClue('clue_decoy_call', result.text);
    }
    if (ext === '1' && (/espresso/.test(spokenLower) || (/green/.test(spokenLower) && /scarf/.test(spokenLower)))) {
      ensureClue('clue_espresso_tray', result.text);
    }
    if (ext === '2' && /freight|locker/.test(spokenLower)) {
      ensureClue('clue_freight_locker', result.text);
    }

    // Ensure hard evidence confrontations visibly shift suspect composure & ElevenLabs v4 voice stability
    const alreadyAdjusted = (result.toolCalls || []).some((tc) => tc.name === 'adjust_composure');
    if (!alreadyAdjusted && (ext === '1' || ext === '2')) {
      const hitHardEvidence =
        /master\s*card|04|zero four|1:47|one forty[- ]?seven|espresso|green.*scarf|scarf|pipe|decoy|lying|contradict/.test(userLower);
      if (hitHardEvidence) {
        const { prev, next } = updateComposure(this.callerId, ext, -22);
        if (stabilityTier(prev) !== stabilityTier(next)) {
          this.sendVoiceConfig(ext, next);
        }
      }
    }

    // Handle formal accusation climax with SFX
    if (accusationResult) {
      this.playSfx(accusationResult.correct ? 'case-solved.mp3' : 'alarm-wrong.mp3', false);
      if (this.activeExtension !== '0') {
        this.activeExtension = '0';
        const c = setActiveExtension(this.callerId, '0', true);
        this.sendVoiceConfig('0', c.composure['0']);
      }
      this.sendSpokenText(accusationResult.speech, { interruptible: true });
      appendMessage(this.callerId, this.callSid, '0', 'assistant', accusationResult.speech, false);
      result.text = accusationResult.speech;
    }

    // Handle voice-commanded extension transfer
    if (transferTarget && transferTarget !== this.activeExtension) {
      if (!streamedAnyText) {
        const handoff = `Patching you to ${CHARACTERS[transferTarget].room}, hang tight.`;
        this.sendSpokenText(handoff, { interruptible: false });
        appendMessage(this.callerId, this.callSid, ext, 'assistant', handoff, false);
      }
      const switched = await this.switchExtension(transferTarget);
      result.switched = switched;
    }

    this.broadcastSnapshot();
    return result;
  }
}
