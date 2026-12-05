import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';
import { CHARACTERS } from './story.js';

fs.mkdirSync(config.dataDir, { recursive: true });
const dbPath = path.join(config.dataDir, 'switchboard408.db');
const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS callers (
    caller_id TEXT PRIMARY KEY,
    display_name TEXT,
    call_count INTEGER NOT NULL DEFAULT 0,
    active_extension TEXT NOT NULL DEFAULT '0',
    solved INTEGER NOT NULL DEFAULT 0,
    solved_rank TEXT,
    solved_at TEXT,
    accusations_made INTEGER NOT NULL DEFAULT 0,
    interruption_count INTEGER NOT NULL DEFAULT 0,
    voice_switches INTEGER NOT NULL DEFAULT 0,
    composure_json TEXT NOT NULL,
    clues_json TEXT NOT NULL,
    gossip_json TEXT NOT NULL,
    last_call_sid TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    caller_id TEXT NOT NULL,
    call_sid TEXT NOT NULL,
    extension TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    interrupted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (caller_id) REFERENCES callers(caller_id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_messages_caller ON messages(caller_id, id DESC);

  CREATE TABLE IF NOT EXISTS telemetry (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    caller_id TEXT NOT NULL,
    call_sid TEXT NOT NULL,
    direction TEXT NOT NULL,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_telemetry_caller ON telemetry(caller_id, id DESC);

  CREATE TABLE IF NOT EXISTS leaderboard (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    caller_label TEXT NOT NULL,
    rank TEXT NOT NULL,
    clues_found INTEGER NOT NULL,
    voice_switches INTEGER NOT NULL,
    duration_sec INTEGER NOT NULL,
    solved_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

function defaultComposure() {
  return {
    '0': CHARACTERS['0'].initialComposure,
    '1': CHARACTERS['1'].initialComposure,
    '2': CHARACTERS['2'].initialComposure,
    '3': CHARACTERS['3'].initialComposure,
  };
}

export function normalizeCallerId(raw) {
  if (!raw) return 'anonymous';
  return String(raw).trim().slice(0, 64);
}

export function maskCallerLabel(callerId) {
  if (callerId.startsWith('sim:') || callerId.startsWith('web:')) {
    return `Detective ${callerId.slice(4, 10).toUpperCase()}`;
  }
  if (callerId.startsWith('+') && callerId.length > 6) {
    return `Line ••••${callerId.slice(-4)}`;
  }
  return `Caller ${callerId.slice(0, 8)}`;
}

export function getOrCreateCaller(rawId) {
  const callerId = normalizeCallerId(rawId);
  let row = db.prepare('SELECT * FROM callers WHERE caller_id = ?').get(callerId);
  if (!row) {
    db.prepare(`
      INSERT INTO callers (caller_id, display_name, composure_json, clues_json, gossip_json)
      VALUES (?, ?, ?, '[]', '[]')
    `).run(callerId, maskCallerLabel(callerId), JSON.stringify(defaultComposure()));
    row = db.prepare('SELECT * FROM callers WHERE caller_id = ?').get(callerId);
  }
  return hydrateCaller(row);
}

function hydrateCaller(row) {
  return {
    callerId: row.caller_id,
    displayName: row.display_name,
    callCount: row.call_count,
    activeExtension: row.active_extension,
    solved: Boolean(row.solved),
    solvedRank: row.solved_rank,
    solvedAt: row.solved_at,
    accusationsMade: row.accusations_made,
    interruptionCount: row.interruption_count,
    voiceSwitches: row.voice_switches,
    composure: JSON.parse(row.composure_json),
    clues: JSON.parse(row.clues_json),
    gossip: JSON.parse(row.gossip_json),
    lastCallSid: row.last_call_sid,
    updatedAt: row.updated_at,
  };
}

export function startNewCall(rawId, callSid) {
  const caller = getOrCreateCaller(rawId);
  const newCount = caller.callCount + 1;
  db.prepare(`
    UPDATE callers
    SET call_count = ?, active_extension = '0', last_call_sid = ?, updated_at = datetime('now')
    WHERE caller_id = ?
  `).run(newCount, callSid, caller.callerId);
  return getOrCreateCaller(caller.callerId);
}

export function resetCallerCase(rawId) {
  const callerId = normalizeCallerId(rawId);
  getOrCreateCaller(callerId);
  db.prepare(`
    UPDATE callers
    SET active_extension = '0',
        solved = 0,
        solved_rank = NULL,
        solved_at = NULL,
        accusations_made = 0,
        interruption_count = 0,
        voice_switches = 0,
        composure_json = ?,
        clues_json = '[]',
        gossip_json = '[]',
        updated_at = datetime('now')
    WHERE caller_id = ?
  `).run(JSON.stringify(defaultComposure()), callerId);
  db.prepare('DELETE FROM messages WHERE caller_id = ?').run(callerId);
  return getOrCreateCaller(callerId);
}

export function setActiveExtension(callerId, ext, incrementSwitch = true) {
  const caller = getOrCreateCaller(callerId);
  const switches = incrementSwitch ? caller.voiceSwitches + 1 : caller.voiceSwitches;
  db.prepare(`
    UPDATE callers SET active_extension = ?, voice_switches = ?, updated_at = datetime('now')
    WHERE caller_id = ?
  `).run(ext, switches, caller.callerId);
  return getOrCreateCaller(caller.callerId);
}

export function recordInterruption(callerId) {
  db.prepare(`
    UPDATE callers SET interruption_count = interruption_count + 1, updated_at = datetime('now')
    WHERE caller_id = ?
  `).run(callerId);
  return getOrCreateCaller(callerId);
}

export function updateComposure(callerId, ext, delta) {
  const caller = getOrCreateCaller(callerId);
  const prev = caller.composure[ext] ?? 80;
  const next = Math.max(0, Math.min(100, prev + delta));
  caller.composure[ext] = next;
  db.prepare(`
    UPDATE callers SET composure_json = ?, updated_at = datetime('now')
    WHERE caller_id = ?
  `).run(JSON.stringify(caller.composure), caller.callerId);
  return { prev, next, caller: getOrCreateCaller(caller.callerId) };
}

export function addClue(callerId, clue) {
  const caller = getOrCreateCaller(callerId);
  const exists = caller.clues.some((c) => c.id === clue.id);
  if (exists) return { added: false, caller };
  const entry = {
    id: clue.id,
    title: clue.title,
    summary: clue.summary,
    quote: clue.quote || '',
    sourceExt: clue.sourceExt || caller.activeExtension,
    discoveredAt: new Date().toISOString(),
  };
  caller.clues.push(entry);
  db.prepare(`
    UPDATE callers SET clues_json = ?, updated_at = datetime('now')
    WHERE caller_id = ?
  `).run(JSON.stringify(caller.clues), caller.callerId);
  return { added: true, entry, caller: getOrCreateCaller(caller.callerId) };
}

export function addGossip(callerId, note) {
  const caller = getOrCreateCaller(callerId);
  const next = [...caller.gossip.slice(-7), { note, at: new Date().toISOString() }];
  db.prepare(`
    UPDATE callers SET gossip_json = ?, updated_at = datetime('now')
    WHERE caller_id = ?
  `).run(JSON.stringify(next), caller.callerId);
  return getOrCreateCaller(caller.callerId);
}

export function recordAccusation(callerId, { correct, rank, durationSec }) {
  const caller = getOrCreateCaller(callerId);
  if (correct) {
    db.prepare(`
      UPDATE callers
      SET solved = 1,
          solved_rank = ?,
          solved_at = datetime('now'),
          accusations_made = accusations_made + 1,
          updated_at = datetime('now')
      WHERE caller_id = ?
    `).run(rank, caller.callerId);
    db.prepare(`
      INSERT INTO leaderboard (caller_label, rank, clues_found, voice_switches, duration_sec)
      VALUES (?, ?, ?, ?, ?)
    `).run(caller.displayName, rank, caller.clues.length, caller.voiceSwitches, Math.max(1, Math.round(durationSec || 60)));
  } else {
    db.prepare(`
      UPDATE callers SET accusations_made = accusations_made + 1, updated_at = datetime('now')
      WHERE caller_id = ?
    `).run(caller.callerId);
  }
  return getOrCreateCaller(caller.callerId);
}

export function appendMessage(callerId, callSid, extension, role, content, interrupted = false) {
  db.prepare(`
    INSERT INTO messages (caller_id, call_sid, extension, role, content, interrupted)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(callerId, callSid, extension, role, content, interrupted ? 1 : 0);
}

export function getRecentMessages(callerId, extension = null, limit = 14) {
  const rows = extension
    ? db.prepare(`
        SELECT extension, role, content, interrupted, created_at
        FROM messages
        WHERE caller_id = ? AND extension = ?
        ORDER BY id DESC LIMIT ?
      `).all(callerId, extension, limit)
    : db.prepare(`
        SELECT extension, role, content, interrupted, created_at
        FROM messages
        WHERE caller_id = ?
        ORDER BY id DESC LIMIT ?
      `).all(callerId, limit);
  return rows.reverse().map((r) => ({
    extension: r.extension,
    role: r.role,
    content: r.content,
    interrupted: Boolean(r.interrupted),
    createdAt: r.created_at,
  }));
}

export function logTelemetry(callerId, callSid, direction, eventType, payload) {
  db.prepare(`
    INSERT INTO telemetry (caller_id, call_sid, direction, event_type, payload_json)
    VALUES (?, ?, ?, ?, ?)
  `).run(callerId, callSid, direction, eventType, JSON.stringify(payload));
}

export function getRecentTelemetry(callerId, limit = 25) {
  const rows = db.prepare(`
    SELECT direction, event_type, payload_json, created_at
    FROM telemetry
    WHERE caller_id = ?
    ORDER BY id DESC LIMIT ?
  `).all(callerId, limit);
  return rows.reverse().map((r) => ({
    direction: r.direction,
    eventType: r.event_type,
    payload: JSON.parse(r.payload_json),
    createdAt: r.created_at,
  }));
}

export function getLeaderboard(limit = 10) {
  return db.prepare(`
    SELECT caller_label, rank, clues_found, voice_switches, duration_sec, solved_at
    FROM leaderboard
    ORDER BY clues_found DESC, duration_sec ASC
    LIMIT ?
  `).all(limit);
}

export function getActiveCallers(limit = 10) {
  return db.prepare(`
    SELECT caller_id, display_name, call_count, active_extension, solved, updated_at
    FROM callers
    ORDER BY updated_at DESC
    LIMIT ?
  `).all(limit);
}
