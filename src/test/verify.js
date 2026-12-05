import assert from 'node:assert/strict';
import WebSocket from 'ws';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3099';
const WS_URL = BASE.replace(/^http/, 'ws') + '/ws';

function waitForMsg(messages, predicate, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const check = () => {
      const hit = messages.find(predicate);
      if (hit) {
        clearInterval(iv);
        clearTimeout(to);
        resolve(hit);
      }
    };
    const iv = setInterval(check, 50);
    const to = setTimeout(() => {
      clearInterval(iv);
      reject(new Error(`Timed out waiting for WS message. Got ${messages.length} msgs: ${JSON.stringify(messages.slice(-5))}`));
    }, timeoutMs);
    check();
  });
}

async function run() {
  console.log('1. Checking /health ...');
  const health = await fetch(`${BASE}/health`).then((r) => r.json());
  assert.equal(health.ok, true);
  assert.equal(health.llmConfigured, true, 'LLM_API_KEY must be set for full E2E test');
  console.log('   OK:', health.llmModel);

  console.log('2. Checking /voice ConversationRelay TwiML ...');
  const twiml = await fetch(`${BASE}/voice`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'CallSid=CA_TEST_001&From=%2B14155550199',
  }).then((r) => r.text());
  assert.ok(twiml.includes('<ConversationRelay'), 'Missing <ConversationRelay>');
  assert.ok(twiml.includes('ttsProvider="ElevenLabs"'), 'Missing ElevenLabs TTS');
  assert.ok(twiml.includes('turnDetection="true"'), 'Missing turnDetection');
  assert.ok(twiml.includes('dtmfDetection="true"'), 'Missing dtmfDetection');
  assert.ok(twiml.includes('applicationReconnect="true"'), 'Missing applicationReconnect');
  assert.ok(twiml.includes('<Failover>'), 'Missing Failover element');
  console.log('   OK: TwiML verified with ElevenLabs v4 + Turn Detection + DTMF + Reconnect + Failover');

  console.log('3. Checking all 5 custom SFX assets ...');
  for (const sfx of ['patch-click.mp3', 'ring-short.mp3', 'intercom-buzz.mp3', 'case-solved.mp3', 'alarm-wrong.mp3']) {
    const r = await fetch(`${BASE}/sfx/${sfx}`);
    assert.equal(r.status, 200, `SFX ${sfx} failed`);
    const buf = await r.arrayBuffer();
    assert.ok(buf.byteLength > 5000, `SFX ${sfx} too small`);
  }
  console.log('   OK: All 5 SFX MP3s served cleanly');

  console.log('4. Connecting simulated Twilio ConversationRelay WebSocket ...');
  const caller = `+1415555${Math.floor(1000 + Math.random() * 8999)}`;
  const ws = new WebSocket(WS_URL);
  const outbound = [];
  ws.on('message', (data) => {
    outbound.push(JSON.parse(data.toString()));
  });
  await new Promise((res, rej) => {
    ws.once('open', res);
    ws.once('error', rej);
  });

  // Send Twilio setup message
  ws.send(JSON.stringify({
    type: 'setup',
    sessionId: 'VX_TEST_001',
    callSid: 'CA_TEST_001',
    from: caller,
    to: '+15550199408',
    callType: 'PSTN',
    customParameters: { callerId: caller, dynamicGreeting: 'false' },
  }));

  await new Promise((r) => setTimeout(r, 250));

  console.log('5. Testing live DTMF switch to Ext 3 (Officer Ray) -> play SFX + mid-call config voice switch ...');
  ws.send(JSON.stringify({ type: 'dtmf', digit: '3' }));
  const rayConfig = await waitForMsg(
    outbound,
    (m) => m.type === 'config' && m.language?.voice?.includes('UgBBYS2sOqTuMpoF3BR0'),
    5000
  );
  const playMsg = outbound.find((m) => m.type === 'play' && m.source.includes('patch-click.mp3'));
  assert.ok(playMsg, 'Missing switchboard patch-click play SFX');
  console.log('   OK: Mid-call config voice switch verified ->', rayConfig.language.voice);

  console.log('6. Asking Officer Ray for Room 408 door logs (live streaming LLM + tool call record_clue) ...');
  const beforeLen = outbound.length;
  ws.send(JSON.stringify({
    type: 'prompt',
    voicePrompt: 'Officer Ray, check the Room 408 keycard door log and tell me who left you away from the cameras.',
    lang: 'en-US',
    last: true,
  }));
  await waitForMsg(outbound, (m, i) => outbound.indexOf(m) >= beforeLen && m.type === 'text' && m.last === true, 15000);
  const rayReply = outbound.slice(beforeLen).filter((m) => m.type === 'text').map((m) => m.token).join('');
  console.log('   Ray replied:', rayReply);
  assert.ok(rayReply.length > 15, 'Ray reply too short');

  const stateAfterRay = await fetch(`${BASE}/api/state/${encodeURIComponent(caller)}`).then((r) => r.json());
  assert.ok(stateAfterRay.caller.clues.length >= 1, `Expected clues pinned after Ray spoke, got ${stateAfterRay.caller.clues.length}`);
  console.log('   OK: Pinned clues after Ray:', stateAfterRay.caller.clues.map((c) => c.id));

  console.log('7. Testing DTMF switch to Ext 2 (Nadia) + Interruption composure drop ...');
  const beforeNadia = outbound.length;
  ws.send(JSON.stringify({ type: 'dtmf', digit: '2' }));
  const nadiaConfig = await waitForMsg(
    outbound,
    (m) => outbound.indexOf(m) >= beforeNadia && m.type === 'config' && m.language?.voice?.includes('ZF6FPAbjXT4488VcRRnw'),
    5000
  );
  console.log('   OK: Switched mid-call to Nadia voice ->', nadiaConfig.language.voice);

  // Interrupt Nadia
  ws.send(JSON.stringify({
    type: 'interrupt',
    utteranceUntilInterrupt: 'I only brought Mister Vance chamomile tea at',
    durationUntilInterruptMs: 540,
  }));
  await new Promise((r) => setTimeout(r, 200));

  const stateAfterInterrupt = await fetch(`${BASE}/api/state/${encodeURIComponent(caller)}`).then((r) => r.json());
  assert.equal(stateAfterInterrupt.caller.interruptionCount, 1, 'Interruption not recorded');
  assert.ok(stateAfterInterrupt.caller.composure['2'] < 88, 'Nadia composure did not drop on interrupt');
  console.log('   OK: Interruption lowered Nadia composure to', stateAfterInterrupt.caller.composure['2']);

  console.log('8. Testing DTMF # Accusation + Formal Accusation -> Case Closed + Leaderboard ...');
  const beforeAccuse = outbound.length;
  ws.send(JSON.stringify({ type: 'dtmf', digit: '#' }));
  await waitForMsg(outbound, (m) => outbound.indexOf(m) >= beforeAccuse && m.type === 'config' && m.language?.voice?.includes('XrExE9yKIg1WjnnlVkGX'), 5000);

  const beforeVerdict = outbound.length;
  ws.send(JSON.stringify({
    type: 'prompt',
    voicePrompt: 'I formally accuse Nadia Laurent. She used Master Card 04 after the fake pipe call and hid the painting.',
    lang: 'en-US',
    last: true,
  }));
  await waitForMsg(outbound, (m) => outbound.indexOf(m) >= beforeVerdict && m.type === 'play' && m.source.includes('case-solved.mp3'), 15000);
  const finalState = await fetch(`${BASE}/api/state/${encodeURIComponent(caller)}`).then((r) => r.json());
  assert.equal(finalState.caller.solved, true, 'Case should be marked solved');
  console.log('   OK: Case solved! Rank:', finalState.caller.solvedRank, '| Clues:', finalState.caller.clues.length);

  ws.close();

  console.log('9. Testing persistent Cross-Call Memory (Call #2 from same caller ID) ...');
  const twiml2 = await fetch(`${BASE}/voice`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `CallSid=CA_TEST_002&From=${encodeURIComponent(caller)}`,
  }).then((r) => r.text());
  assert.ok(twiml2.includes('Inspector'), 'Returning solved caller should be greeted as Inspector');
  console.log('   OK: Persistent cross-call memory verified!');

  console.log('\nALL 9 END-TO-END SWITCHBOARD 408 TESTS PASSED!');
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
