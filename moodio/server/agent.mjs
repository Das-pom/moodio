import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');

const HOST = process.env.MOODIO_AGENT_HOST || '127.0.0.1';
const PORT = Number(process.env.MOODIO_AGENT_PORT || 8791);
const FRONTEND_ORIGINS = splitList(process.env.CORS_ALLOW_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173');
const MAX_JSON_BYTES = 16 * 1024;
const ALARM_STORE_PATH = process.env.MOODIO_AGENT_ALARMS_FILE || join(rootDir, '.moodio-agent', 'alarms.json');
const ALARM_CHECK_INTERVAL_MS = Number(process.env.MOODIO_AGENT_ALARM_CHECK_MS || 15_000);
const MISSED_ALARM_REPLAY_MS = Number(process.env.MOODIO_AGENT_MISSED_ALARM_REPLAY_MS || 120_000);
const DEFAULT_ALARMS = [
  {
    id: 'morning',
    enabled: false,
    time: '08:00',
    routine: 'morning',
    days: [0, 1, 2, 3, 4, 5, 6],
  },
];

const clients = new Set();
let alarms = loadAlarms();
let lastEventId = 0;
const missedAlarmEvents = [];

const server = createServer(async (req, res) => {
  try {
    applyCorsHeaders(req, res);
    if (handleCors(req, res)) return;

    const url = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${PORT}`}`);

    if (url.pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        clients: clients.size,
        alarms: summarizeAlarms(alarms),
      });
      return;
    }

    if (url.pathname === '/events') {
      handleEventStream(req, res);
      return;
    }

    if (url.pathname === '/alarms' && req.method === 'GET') {
      sendJson(res, 200, {
        alarms,
        now: serializeAgentNow(),
      });
      return;
    }

    if (url.pathname === '/alarms' && req.method === 'POST') {
      const payload = await readJson(req);
      const alarm = upsertAlarm(payload);
      saveAlarms();
      broadcastAlarmUpdated(alarm, 'upsert');
      sendJson(res, 200, { ok: true, alarm, alarms });
      return;
    }

    const alarmAction = matchAlarmAction(url.pathname);
    if (alarmAction && req.method === 'POST') {
      const alarm = findAlarm(alarmAction.alarmId);
      if (!alarm) {
        sendJson(res, 404, { error: 'Alarm not found' });
        return;
      }

      if (alarmAction.action === 'fire') {
        const event = fireAlarm(alarm, 'manual-test');
        sendJson(res, 202, { ok: true, alarm, event });
        return;
      }

      if (alarmAction.action === 'enable' || alarmAction.action === 'disable') {
        alarm.enabled = alarmAction.action === 'enable';
        saveAlarms();
        broadcastAlarmUpdated(alarm, alarm.enabled ? 'enable' : 'disable');
        sendJson(res, 200, { ok: true, alarm, alarms });
        return;
      }
    }

    if (url.pathname === '/alarms/fire' && req.method === 'POST') {
      const payload = await readJson(req);
      const alarmId = stringOr(payload.alarmId, 'manual');
      const alarm = findAlarm(alarmId);
      const event = broadcast('alarm_fired', {
        alarmId,
        routine: stringOr(payload.routine, alarm?.routine || 'morning'),
        source: stringOr(payload.source, 'manual'),
        ...(alarm?.time ? { scheduledTime: alarm.time } : {}),
        time: new Date().toISOString(),
      });
      sendJson(res, 202, { ok: true, event });
      return;
    }

    if (url.pathname === '/wake-word/fire' && req.method === 'POST') {
      const payload = await readJson(req);
      const event = broadcast('wake_word', {
        transcript: stringOr(payload.transcript, '在么在么'),
        source: stringOr(payload.source, 'manual'),
        time: new Date().toISOString(),
      });
      sendJson(res, 202, { ok: true, event });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    console.error('[agent] request failed:', err?.message || String(err));
    sendJson(res, 500, { error: 'Internal server error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[agent] listening on http://${HOST}:${PORT}`);
  console.log(`[agent] alarm store: ${ALARM_STORE_PATH}`);
  console.log(`[agent] alarms: ${summarizeAlarms(alarms)}`);
});

setInterval(checkScheduledAlarms, ALARM_CHECK_INTERVAL_MS).unref();

function handleEventStream(req, res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    ...corsHeaders(req),
  });
  res.write(': connected\n\n');

  const client = { res };
  clients.add(client);
  console.log(`[agent] client connected (${clients.size})`);
  replayMissedAlarmEvents(res);

  const heartbeat = setInterval(() => {
    res.write(`: heartbeat ${Date.now()}\n\n`);
  }, 25_000);

  req.on('close', () => {
    clearInterval(heartbeat);
    clients.delete(client);
    console.log(`[agent] client disconnected (${clients.size})`);
  });
}

function broadcast(type, payload) {
  const hadClients = clients.size > 0;
  const event = {
    id: ++lastEventId,
    type,
    payload,
    createdAt: new Date().toISOString(),
  };

  for (const client of clients) {
    writeSseEvent(client.res, event);
  }

  if (type === 'alarm_fired' && !hadClients) {
    rememberMissedAlarmEvent(event);
  }

  console.log(`[agent] ${type}: ${JSON.stringify(payload)}`);
  return event;
}

function rememberMissedAlarmEvent(event) {
  pruneMissedAlarmEvents();
  missedAlarmEvents.push({
    event,
    expiresAt: Date.now() + MISSED_ALARM_REPLAY_MS,
  });
}

function replayMissedAlarmEvents(res) {
  pruneMissedAlarmEvents();
  for (const item of missedAlarmEvents) {
    writeSseEvent(res, item.event);
  }
  missedAlarmEvents.length = 0;
}

function pruneMissedAlarmEvents() {
  const now = Date.now();
  for (let i = missedAlarmEvents.length - 1; i >= 0; i -= 1) {
    if (missedAlarmEvents[i].expiresAt <= now) {
      missedAlarmEvents.splice(i, 1);
    }
  }
}

function writeSseEvent(res, event) {
  res.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
}

function checkScheduledAlarms(now = new Date()) {
  const day = now.getDay();
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const dayKey = dateKey(now);

  for (const alarm of alarms) {
    if (!alarm.enabled) continue;
    if (alarm.time !== hhmm) continue;
    if (!alarm.days.includes(day)) continue;
    if (alarm.lastFiredDate === dayKey) continue;

    alarm.lastFiredDate = dayKey;
    fireAlarm(alarm, 'schedule');
    saveAlarms();
  }
}

function fireAlarm(alarm, source) {
  return broadcast('alarm_fired', {
    alarmId: alarm.id,
    routine: alarm.routine,
    source,
    scheduledTime: alarm.time,
    time: new Date().toISOString(),
  });
}

function broadcastAlarmUpdated(alarm, source) {
  return broadcast('alarm_updated', {
    alarm: cloneJson(alarm),
    alarms: cloneJson(alarms),
    source,
    time: new Date().toISOString(),
  });
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function loadAlarms() {
  try {
    const raw = readFileSync(ALARM_STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed.alarms)) return normalizeAlarms(DEFAULT_ALARMS);
    return normalizeAlarms(parsed.alarms);
  } catch {
    const defaults = normalizeAlarms(DEFAULT_ALARMS);
    persistAlarms(defaults);
    return defaults;
  }
}

function saveAlarms() {
  persistAlarms(alarms);
}

function persistAlarms(nextAlarms) {
  mkdirSync(dirname(ALARM_STORE_PATH), { recursive: true });
  writeFileSync(ALARM_STORE_PATH, `${JSON.stringify({ alarms: nextAlarms }, null, 2)}\n`);
}

function upsertAlarm(payload) {
  const alarm = normalizeAlarm({
    id: stringOr(payload.id, 'morning'),
    enabled: typeof payload.enabled === 'boolean' ? payload.enabled : false,
    time: stringOr(payload.time, '08:00'),
    routine: stringOr(payload.routine, 'morning'),
    days: Array.isArray(payload.days) ? payload.days : [0, 1, 2, 3, 4, 5, 6],
    lastFiredDate: typeof payload.lastFiredDate === 'string' ? payload.lastFiredDate : undefined,
  });

  const existing = alarms.findIndex(item => item.id === alarm.id);
  if (existing >= 0) {
    alarms[existing] = { ...alarms[existing], ...alarm };
    return alarms[existing];
  }

  alarms.push(alarm);
  return alarm;
}

function normalizeAlarms(value) {
  const byId = new Map();
  for (const item of value) {
    const alarm = normalizeAlarm(item);
    byId.set(alarm.id, alarm);
  }
  return [...byId.values()];
}

function normalizeAlarm(value) {
  const id = stringOr(value.id, 'morning').replace(/[^a-z0-9_-]/gi, '').slice(0, 48) || 'morning';
  const time = normalizeAlarmTime(value.time);
  const routine = stringOr(value.routine, 'morning');
  const days = normalizeAlarmDays(value.days);
  const lastFiredDate = typeof value.lastFiredDate === 'string' ? value.lastFiredDate : undefined;

  return {
    id,
    enabled: Boolean(value.enabled),
    time,
    routine,
    days,
    ...(lastFiredDate ? { lastFiredDate } : {}),
  };
}

function normalizeAlarmTime(value) {
  if (typeof value !== 'string') return '08:00';
  const match = value.trim().match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  return match ? `${match[1]}:${match[2]}` : '08:00';
}

function normalizeAlarmDays(value) {
  const source = Array.isArray(value) ? value : [0, 1, 2, 3, 4, 5, 6];
  const days = [...new Set(source
    .map(item => Number(item))
    .filter(item => Number.isInteger(item) && item >= 0 && item <= 6))]
    .sort((a, b) => a - b);
  return days.length > 0 ? days : [0, 1, 2, 3, 4, 5, 6];
}

function findAlarm(alarmId) {
  return alarms.find(alarm => alarm.id === alarmId) ?? null;
}

function matchAlarmAction(pathname) {
  const match = pathname.match(/^\/alarms\/([^/]+)\/(fire|enable|disable)$/);
  if (!match) return null;
  return {
    alarmId: decodeURIComponent(match[1]),
    action: match[2],
  };
}

function summarizeAlarms(value) {
  return value.map(alarm => `${alarm.enabled ? 'on' : 'off'}:${alarm.id}@${alarm.time}`).join(',');
}

function serializeAgentNow(now = new Date()) {
  return {
    iso: now.toISOString(),
    localDate: dateKey(now),
    localTime: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
    day: now.getDay(),
  };
}

function dateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function handleCors(req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      ...corsHeaders(req),
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-allow-headers': 'content-type',
      'access-control-max-age': '86400',
    });
    res.end();
    return true;
  }
  return false;
}

function corsHeaders(req) {
  const origin = req.headers.origin;
  const allowedOrigin = origin && FRONTEND_ORIGINS.includes(origin) ? origin : FRONTEND_ORIGINS[0];
  return {
    'access-control-allow-origin': allowedOrigin,
    vary: 'Origin',
  };
}

function applyCorsHeaders(req, res) {
  for (const [key, value] of Object.entries(corsHeaders(req))) {
    res.setHeader(key, value);
  }
}

async function readJson(req) {
  const raw = await readRequestBody(req, MAX_JSON_BYTES);
  if (!raw) return {};

  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('Invalid JSON body');
    err.statusCode = 400;
    throw err;
  }
}

async function readRequestBody(req, maxBytes) {
  const chunks = [];
  let total = 0;

  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error('Request body too large');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }

  return Buffer.concat(chunks).toString('utf8');
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function splitList(value) {
  return value.split(',').map(item => item.trim()).filter(Boolean);
}

function stringOr(value, fallback) {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}
