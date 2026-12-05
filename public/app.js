const state = {
  config: null,
  callerId: localStorage.getItem('sb408_callerId') || `sim:${Math.random().toString(36).slice(2, 8)}`,
  snapshot: null,
  es: null,
  twilioDevice: null,
  activeCall: null,
  busy: false,
};

localStorage.setItem('sb408_callerId', state.callerId);

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatAudioTags(text) {
  return escapeHtml(text).replace(/\[([^\]]+)\]/g, '<span class="audio-tag">[$1]</span>');
}

function playLocalSfx(filename) {
  if (!$('sfxToggle')?.checked) return;
  try {
    const audio = new Audio(`/sfx/${filename}`);
    audio.volume = 0.65;
    audio.play().catch(() => {});
  } catch {}
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  return res.json();
}

function renderSnapshot(snap) {
  if (!snap || !snap.caller) return;
  state.snapshot = snap;
  const { caller, characters, transcript, telemetry } = snap;

  // Header stats
  $('callBadge').textContent = `Call #${caller.callCount} · ${caller.displayName}`;
  $('statCalls').textContent = caller.callCount;
  $('statSwitches').textContent = caller.voiceSwitches;
  $('statInterrupts').textContent = caller.interruptionCount;
  $('statClues').textContent = `${caller.clues.length}/${snap.totalClues}`;
  $('clueCounter').textContent = `${caller.clues.length} / ${snap.totalClues} Clues Pinned`;

  // Solved banner
  const banner = $('solvedBanner');
  if (caller.solved) {
    banner.style.display = 'block';
    banner.innerHTML = `<strong>CASE CLOSED — ${escapeHtml(caller.solvedRank || 'Chief Inspector')}</strong> · You exposed Nadia Laurent and recovered the Room 408 Vermeer with ${caller.clues.length}/4 clues pinned.`;
  } else {
    banner.style.display = 'none';
  }

  // Extension switchboard cards
  const extList = $('extensionList');
  extList.innerHTML = characters
    .map((c) => {
      const isActive = caller.activeExtension === c.ext;
      const tier = c.composure < 35 ? 'cracked' : c.composure < 68 ? 'rattled' : '';
      return `
        <button class="ext-card ${isActive ? 'active' : ''}" data-ext="${c.ext}">
          <div class="ext-top">
            <span class="ext-badge mono">
              <span class="ext-bulb"></span>
              EXT ${c.ext} · ${escapeHtml(c.room.toUpperCase())}
            </span>
            <span class="mono" style="font-size:10px;color:var(--text-muted);">${escapeHtml(c.accentLabel)}</span>
          </div>
          <div class="ext-name serif">${escapeHtml(c.name)}</div>
          <div class="ext-role">${escapeHtml(c.role)}</div>
          <div class="composure-row mono">
            <span>Composure</span>
            <span>${c.composure}%</span>
          </div>
          <div class="meter">
            <div class="meter-fill ${tier}" style="width:${c.composure}%"></div>
          </div>
          <div class="voice-chip mono">ElevenLabs: ${escapeHtml(c.voiceString)}</div>
        </button>
      `;
    })
    .join('');

  extList.querySelectorAll('.ext-card').forEach((btn) => {
    btn.addEventListener('click', () => triggerDtmf(btn.dataset.ext));
  });

  // Evidence board
  const catalog = state.config?.clueCatalog || [];
  const foundMap = new Map(caller.clues.map((c) => [c.id, c]));
  $('cluesGrid').innerHTML = catalog
    .map((item, idx) => {
      const found = foundMap.get(item.id);
      if (found) {
        return `
          <div class="clue-card found">
            <div class="clue-pin mono">PINNED · EXT ${escapeHtml(found.sourceExt)}</div>
            <div class="clue-title serif">${escapeHtml(found.title)}</div>
            <div class="clue-quote">"${escapeHtml(found.quote || found.summary)}"</div>
          </div>
        `;
      }
      return `
        <div class="clue-card">
          <div class="clue-pin mono">EVIDENCE SLOT 0${idx + 1} · LOCKED</div>
          <div class="clue-title" style="color:var(--text-muted);">Unverified Lead</div>
          <div class="clue-quote" style="color:var(--text-muted);">Interrogate the 4th floor & security to pin this clue.</div>
        </div>
      `;
    })
    .join('');

  // Transcript
  const wire = $('wireLog');
  if (!transcript || transcript.length === 0) {
    wire.innerHTML = `<div style="color:var(--text-muted);font-size:13px;padding:12px;">Click <strong>Start Simulator Call</strong> or dial the Twilio number to open the Hotel Meridian switchboard at 2:14 AM.</div>`;
  } else {
    const charByExt = Object.fromEntries(characters.map((c) => [c.ext, c]));
    wire.innerHTML = transcript
      .map((m) => {
        const isUser = m.role === 'user';
        const speaker = isUser ? 'YOU (DETECTIVE)' : `${charByExt[m.extension]?.shortName || 'Switchboard'} · EXT ${m.extension}`;
        return `
          <div class="msg ${m.role} ${m.interrupted ? 'interrupted' : ''}">
            <div class="msg-meta mono">
              <span>${escapeHtml(speaker)}</span>
              ${m.interrupted ? '<span style="color:#fca5a5;">INTERRUPTED</span>' : ''}
            </div>
            <div>${formatAudioTags(m.content)}</div>
          </div>
        `;
      })
      .join('');
    wire.scrollTop = wire.scrollHeight;
  }

  // Telemetry wire
  const tel = $('telemetryFeed');
  if (!telemetry || telemetry.length === 0) {
    tel.innerHTML = `<div style="color:var(--text-muted);padding:6px;">Live Twilio Conversation Relay frames (config, play, dtmf, interrupt, tool_call) will stream here.</div>`;
  } else {
    tel.innerHTML = telemetry
      .slice(-24)
      .reverse()
      .map((t) => {
        const arrow = t.direction === 'outbound' ? '→ TWILIO' : t.direction === 'inbound' ? '← TWILIO' : '⚡ ENGINE';
        const compact = JSON.stringify(t.payload);
        return `
          <div class="tel-item ${escapeHtml(t.eventType)}">
            <div class="tel-head">
              <span>${arrow} · ${escapeHtml(t.eventType)}</span>
            </div>
            <div class="tel-json">${escapeHtml(compact.length > 260 ? compact.slice(0, 260) + '…' : compact)}</div>
          </div>
        `;
      })
      .join('');
  }
}

function connectSSE(callerId) {
  if (state.es) state.es.close();
  state.es = new EventSource(`/api/events?callerId=${encodeURIComponent(callerId)}`);
  state.es.onmessage = (evt) => {
    try {
      const msg = JSON.parse(evt.data);
      if (msg.type === 'snapshot') {
        renderSnapshot(msg.payload);
      } else if (msg.type === 'sfx' && !state.activeCall) {
        playLocalSfx(msg.payload.filename);
      } else if (msg.type === 'clue') {
        refreshLeaderboard();
      }
    } catch {}
  };
}

async function refreshLeaderboard() {
  try {
    const data = await api('/api/leaderboard');
    const box = $('leaderboardBox');
    if (!data.leaderboard?.length) {
      box.innerHTML = `<div style="font-size:12px;color:var(--text-muted);">No cases cracked yet. Crack Room 408 to claim the top badge.</div>`;
      return;
    }
    box.innerHTML = data.leaderboard
      .map(
        (r, i) => `
        <div class="leaderboard-row mono">
          <span>#${i + 1} ${escapeHtml(r.caller_label)} · <strong style="color:var(--brass-bright);">${escapeHtml(r.rank)}</strong></span>
          <span style="color:var(--text-muted);">${r.clues_found}/4 · ${r.duration_sec}s</span>
        </div>`
      )
      .join('');
  } catch {}
}

async function refreshCallerList() {
  try {
    const data = await api('/api/callers');
    const sel = $('callerSelect');
    const current = state.callerId;
    const opts = [`<option value="${escapeHtml(current)}">Current (${escapeHtml(current.slice(0, 14))})</option>`];
    for (const c of data.callers || []) {
      if (c.caller_id === current) continue;
      opts.push(`<option value="${escapeHtml(c.caller_id)}">${escapeHtml(c.display_name)} (Calls: ${c.call_count})</option>`);
    }
    sel.innerHTML = opts.join('');
  } catch {}
}

async function triggerDtmf(digit) {
  if (state.activeCall) {
    state.activeCall.sendDigits(String(digit));
    return;
  }
  if (state.busy) return;
  state.busy = true;
  try {
    const data = await api('/api/sim/dtmf', {
      method: 'POST',
      body: JSON.stringify({ callerId: state.callerId, digit }),
    });
    if (data.snapshot) renderSnapshot(data.snapshot);
  } finally {
    state.busy = false;
  }
}

async function sendSimMessage(text) {
  if (!text || state.busy) return;
  state.busy = true;
  $('simInput').disabled = true;
  try {
    const data = await api('/api/sim/message', {
      method: 'POST',
      body: JSON.stringify({ callerId: state.callerId, text }),
    });
    if (data.snapshot) renderSnapshot(data.snapshot);
    refreshLeaderboard();
    refreshCallerList();
  } finally {
    state.busy = false;
    $('simInput').disabled = false;
    $('simInput').focus();
  }
}

async function startBrowserVoiceCall() {
  if (!window.Twilio?.Device) {
    alert('Twilio Voice JS SDK is still loading. Try again in a second.');
    return;
  }
  const btn = $('browserCallBtn');
  btn.disabled = true;
  btn.textContent = 'Connecting…';
  try {
    const identity = state.callerId.replace(/^sim:|^web:/, '').replace(/[^a-zA-Z0-9_-]/g, '');
    const tok = await api('/api/token', { method: 'POST', body: JSON.stringify({ identity }) });
    if (!tok.token) throw new Error(tok.error || 'Could not mint Twilio token');

    state.callerId = tok.callerId;
    localStorage.setItem('sb408_callerId', state.callerId);
    connectSSE(state.callerId);

    if (state.twilioDevice) {
      state.twilioDevice.destroy();
    }
    state.twilioDevice = new window.Twilio.Device(tok.token, {
      logLevel: 1,
      codecPreferences: ['opus', 'pcmu'],
    });

    const call = await state.twilioDevice.connect({ params: { callerId: state.callerId } });
    state.activeCall = call;

    call.on('accept', () => {
      $('statusLamp').className = 'lamp-dot live';
      btn.style.display = 'none';
      $('hangupBtn').style.display = 'inline-flex';
    });

    const onEnd = () => {
      state.activeCall = null;
      btn.style.display = 'inline-flex';
      btn.disabled = false;
      btn.textContent = 'Call Live in Browser';
      $('hangupBtn').style.display = 'none';
      refreshCallerList();
      refreshLeaderboard();
    };
    call.on('disconnect', onEnd);
    call.on('cancel', onEnd);
    call.on('error', (err) => {
      console.error('Twilio call error', err);
      onEnd();
    });
  } catch (err) {
    alert(err.message);
    btn.disabled = false;
    btn.textContent = 'Call Live in Browser';
  }
}

async function init() {
  state.config = await api('/api/config');

  if (state.config.phoneNumber) {
    $('phoneLabel').textContent = `Dial ${state.config.phoneNumber}`;
    $('statusLamp').className = 'lamp-dot live';
  } else {
    $('phoneLabel').textContent = 'Simulator + ConversationRelay Ready';
    $('statusLamp').className = 'lamp-dot amber';
  }

  const callBtn = $('browserCallBtn');
  if (state.config.voiceSdkReady) {
    callBtn.disabled = false;
    callBtn.addEventListener('click', startBrowserVoiceCall);
  } else {
    callBtn.disabled = true;
    callBtn.title = 'Add TWILIO_API_KEY + TWILIO_TWIML_APP_SID to enable browser WebRTC calling';
  }

  $('hangupBtn').addEventListener('click', () => {
    if (state.activeCall) state.activeCall.disconnect();
  });

  $('simStartBtn').addEventListener('click', async () => {
    const snap = await api('/api/sim/start', {
      method: 'POST',
      body: JSON.stringify({ callerId: state.callerId }),
    });
    renderSnapshot(snap);
    refreshCallerList();
  });

  $('resetBtn').addEventListener('click', async () => {
    const snap = await api(`/api/reset/${encodeURIComponent(state.callerId)}`, { method: 'POST' });
    renderSnapshot(snap);
  });

  $('interruptBtn').addEventListener('click', async () => {
    const data = await api('/api/sim/interrupt', {
      method: 'POST',
      body: JSON.stringify({
        callerId: state.callerId,
        utteranceUntilInterrupt: 'Listen, I already told you I stayed inside my room the entire—',
      }),
    });
    if (data.snapshot) renderSnapshot(data.snapshot);
  });

  $('simForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('simInput');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    sendSimMessage(text);
  });

  document.querySelectorAll('.key-btn').forEach((btn) => {
    btn.addEventListener('click', () => triggerDtmf(btn.dataset.digit));
  });

  document.querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => sendSimMessage(chip.dataset.prompt));
  });

  $('callerSelect').addEventListener('change', async (e) => {
    const selected = e.target.value;
    if (!selected) return;
    state.callerId = selected;
    connectSSE(selected);
    const snap = await api(`/api/state/${encodeURIComponent(selected)}`);
    renderSnapshot(snap);
  });

  connectSSE(state.callerId);
  const initialSnap = await api(`/api/state/${encodeURIComponent(state.callerId)}`);
  renderSnapshot(initialSnap);
  refreshLeaderboard();
  refreshCallerList();
}

init();
