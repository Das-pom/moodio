import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync, createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const rootDir = resolve(__dirname, '..');

loadEnvFile(join(rootDir, '.env'));
loadEnvFile(join(rootDir, '.env.local'));

const PORT = Number(process.env.MOODIO_GATEWAY_PORT || process.env.PORT || 8787);
const HOST = process.env.MOODIO_GATEWAY_HOST || '127.0.0.1';
const NCM_BASE_URL = trimTrailingSlash(process.env.NCM_API_BASE_URL || 'http://127.0.0.1:3000');
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY || '';
const BAIDU_TTS_API_KEY = process.env.BAIDU_TTS_API_KEY || '';
const BAIDU_TTS_SECRET_KEY = process.env.BAIDU_TTS_SECRET_KEY || '';
const STT_PROVIDER = process.env.MOODIO_STT_PROVIDER || '';
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
const OPENAI_API_BASE_URL = trimTrailingSlash(process.env.OPENAI_API_BASE_URL || 'https://api.openai.com/v1');
const OPENAI_STT_MODEL = process.env.OPENAI_STT_MODEL || 'gpt-4o-mini-transcribe';
const DEFAULT_SESSION_SECRET = 'moodio-dev-session-secret-change-before-public-release';
const SESSION_SECRET = process.env.MOODIO_SESSION_SECRET || DEFAULT_SESSION_SECRET;
const FRONTEND_ORIGINS = splitList(process.env.CORS_ALLOW_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173');
const STATIC_DIR = resolve(rootDir, process.env.MOODIO_STATIC_DIR || 'dist');
const MAX_JSON_BYTES = 32 * 1024;
const MAX_STT_JSON_BYTES = 8 * 1024 * 1024;
const SESSION_COOKIE = 'moodio_netease_session';

const NCM_ENDPOINTS = new Set([
  '/search',
  '/song/url',
  '/song/detail',
  '/lyric',
  '/login/qr/key',
  '/login/qr/create',
  '/login/qr/check',
  '/user/account',
  '/user/playlist',
  '/user/record',
  '/likelist',
  '/song/like',
  '/playlist/create',
  '/playlist/tracks',
  '/playlist/track/all',
  '/recommend/songs',
  '/recommend/resource',
  '/simi/song',
  '/simi/artist',
  '/artist/detail',
]);

const rateBuckets = new Map();
let baiduToken = '';
let baiduTokenExpiresAt = 0;

if (process.env.NODE_ENV === 'production' && SESSION_SECRET === DEFAULT_SESSION_SECRET) {
  throw new Error('MOODIO_SESSION_SECRET must be configured in production');
}

const server = createServer(async (req, res) => {
  try {
    applySecurityHeaders(req, res);

    if (handleCors(req, res)) return;

    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const clientIp = getClientIp(req);

    if (url.pathname === '/health') {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      if (!checkRateLimit(clientIp, 'music', 180, 60_000)) {
        sendJson(res, 429, { code: 429, message: 'Too many music API requests' });
        return;
      }
      await handleNeteaseProxy(req, res, url);
      return;
    }

    if (url.pathname === '/llm/chat/completions') {
      if (!checkRateLimit(clientIp, 'llm', 40, 60_000)) {
        sendJson(res, 429, { error: { message: 'Too many chat requests' } });
        return;
      }
      await handleDeepSeekProxy(req, res);
      return;
    }

    if (url.pathname === '/tts/audio') {
      if (!checkRateLimit(clientIp, 'tts', 80, 60_000)) {
        sendJson(res, 429, { error: 'Too many TTS requests' });
        return;
      }
      await handleTtsAudio(req, res);
      return;
    }

    if (url.pathname === '/tts/health') {
      sendJson(res, BAIDU_TTS_API_KEY && BAIDU_TTS_SECRET_KEY ? 200 : 503, {
        configured: Boolean(BAIDU_TTS_API_KEY && BAIDU_TTS_SECRET_KEY),
      });
      return;
    }

    if (url.pathname === '/stt/health') {
      const configured = STT_PROVIDER === 'mock' || (STT_PROVIDER === 'openai' && Boolean(OPENAI_API_KEY));
      sendJson(res, configured ? 200 : 503, {
        configured,
        provider: STT_PROVIDER || null,
        model: STT_PROVIDER === 'openai' ? OPENAI_STT_MODEL : null,
      });
      return;
    }

    if (url.pathname === '/stt/transcribe') {
      if (!checkRateLimit(clientIp, 'stt', 30, 60_000)) {
        sendJson(res, 429, { error: 'Too many STT requests' });
        return;
      }
      await handleSpeechToText(req, res);
      return;
    }

    if (url.pathname === '/auth/logout' && req.method === 'POST') {
      clearSessionCookie(res);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (url.pathname === '/auth/status') {
      await handleAuthStatus(req, res);
      return;
    }

    serveStaticOrIndex(req, res, url);
  } catch (err) {
    console.error('[gateway] request failed:', sanitizeForLog(err?.message || String(err)));
    sendJson(res, 500, { error: 'Internal server error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[gateway] listening on http://${HOST}:${PORT}`);
  console.log(`[gateway] NCM upstream: ${NCM_BASE_URL}`);
});

async function handleNeteaseProxy(req, res, url) {
  const endpoint = url.pathname.replace(/^\/api/, '') || '/';
  if (!NCM_ENDPOINTS.has(endpoint)) {
    sendJson(res, 404, { code: 404, message: 'Endpoint is not allowed' });
    return;
  }

  if (!['GET', 'POST'].includes(req.method || 'GET')) {
    sendJson(res, 405, { code: 405, message: 'Method not allowed' });
    return;
  }

  const upstreamUrl = new URL(`${NCM_BASE_URL}${endpoint}`);
  for (const [key, value] of url.searchParams.entries()) {
    if (isBlockedNcmParam(key)) continue;
    upstreamUrl.searchParams.append(key, value);
  }

  const neteaseCookie = readNeteaseSession(req);
  if (neteaseCookie) upstreamUrl.searchParams.set('cookie', neteaseCookie);

  let body;
  const headers = {};
  if (req.method === 'POST') {
    const raw = await readRequestBody(req, MAX_JSON_BYTES);
    if (raw.length > 0) {
      const contentType = req.headers['content-type'] || 'application/json';
      headers['content-type'] = contentType;
      body = stripSensitiveBodyParams(raw, contentType);
    }
  }

  const upstreamResp = await fetch(upstreamUrl, {
    method: req.method,
    headers,
    body,
    redirect: 'manual',
  });

  const contentType = upstreamResp.headers.get('content-type') || 'application/json; charset=utf-8';
  const buffer = Buffer.from(await upstreamResp.arrayBuffer());

  if (endpoint === '/login/qr/check' && contentType.includes('application/json')) {
    const payload = JSON.parse(buffer.toString('utf8'));
    const loginCookie = extractNeteaseLoginCookie(payload, upstreamResp);
    if (payload?.code === 803 && loginCookie) {
      setSessionCookie(res, loginCookie);
      delete payload.cookie;
    }
    sendJson(res, upstreamResp.status, payload);
    return;
  }

  res.writeHead(upstreamResp.status, {
    'content-type': contentType,
    'cache-control': 'no-store',
  });
  res.end(buffer);
}

async function handleDeepSeekProxy(req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: { message: 'Method not allowed' } });
    return;
  }
  if (!DEEPSEEK_API_KEY) {
    sendJson(res, 503, { error: { message: 'LLM provider is not configured' } });
    return;
  }

  const raw = await readRequestBody(req, 96 * 1024);
  const upstreamResp = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${DEEPSEEK_API_KEY}`,
    },
    body: raw,
  });

  res.writeHead(upstreamResp.status, {
    'content-type': upstreamResp.headers.get('content-type') || 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });

  if (upstreamResp.body) {
    for await (const chunk of upstreamResp.body) res.write(chunk);
    res.end();
  } else {
    res.end();
  }
}

async function handleAuthStatus(req, res) {
  const hasCookieSession = Boolean(readCookie(req, SESSION_COOKIE));
  const neteaseCookie = readNeteaseSession(req);
  if (!neteaseCookie) {
    sendJson(res, 200, {
      ok: true,
      hasSession: false,
      hasCookieSession,
      loggedIn: false,
    });
    return;
  }

  try {
    const upstreamUrl = new URL(`${NCM_BASE_URL}/user/account`);
    upstreamUrl.searchParams.set('cookie', neteaseCookie);
    upstreamUrl.searchParams.set('timestamp', String(Date.now()));
    const upstreamResp = await fetch(upstreamUrl, { redirect: 'manual' });
    const payload = await upstreamResp.json();
    sendJson(res, 200, {
      ok: true,
      hasSession: true,
      hasCookieSession,
      loggedIn: payload?.code === 200 && Boolean(payload?.profile),
      code: payload?.code,
      userId: payload?.profile?.userId ?? null,
      nickname: payload?.profile?.nickname ?? null,
    });
  } catch (err) {
    console.warn('[gateway] auth status check failed:', sanitizeForLog(err?.message || String(err)));
    sendJson(res, 200, {
      ok: true,
      hasSession: true,
      hasCookieSession,
      loggedIn: false,
      error: 'account_check_failed',
    });
  }
}

async function handleTtsAudio(req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }
  if (!BAIDU_TTS_API_KEY || !BAIDU_TTS_SECRET_KEY) {
    sendJson(res, 503, { error: 'TTS provider is not configured' });
    return;
  }

  const payload = await readJson(req, MAX_JSON_BYTES);
  const text = sanitizeTtsText(payload?.text || '');
  if (!text) {
    sendJson(res, 400, { error: 'Missing text' });
    return;
  }

  const token = await getBaiduToken();
  const params = new URLSearchParams({
    tok: token,
    tex: text,
    per: '4194',
    spd: '6',
    pit: '5',
    vol: '8',
    aue: '3',
    cuid: 'moodio-web',
    ctp: '1',
    lan: 'zh',
  });

  const upstreamResp = await fetch('https://tsn.baidu.com/text2audio', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: params,
  });
  const contentType = upstreamResp.headers.get('content-type') || '';
  const buffer = Buffer.from(await upstreamResp.arrayBuffer());

  if (!upstreamResp.ok || contentType.includes('application/json')) {
    console.warn('[gateway] TTS provider error:', upstreamResp.status);
    sendJson(res, 502, { error: 'TTS provider failed' });
    return;
  }

  res.writeHead(200, {
    'content-type': contentType || 'audio/mpeg',
    'cache-control': 'no-store',
    'content-length': buffer.length,
  });
  res.end(buffer);
}

async function handleSpeechToText(req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  const payload = await readJson(req, MAX_STT_JSON_BYTES);
  const audioBase64 = typeof payload.audioBase64 === 'string' ? payload.audioBase64 : '';
  const mimeType = typeof payload.mimeType === 'string' ? payload.mimeType : 'audio/webm';

  if (!audioBase64) {
    sendJson(res, 400, { error: 'Missing audioBase64' });
    return;
  }

  const audioBytes = Buffer.from(audioBase64, 'base64');
  if (audioBytes.length === 0) {
    sendJson(res, 400, { error: 'Empty audio payload' });
    return;
  }

  if (STT_PROVIDER === 'mock') {
    sendJson(res, 200, {
      text: sanitizeTranscript(payload.mockTranscript || '测试语音输入'),
      provider: 'mock',
      audio: {
        bytes: audioBytes.length,
        mimeType,
      },
    });
    return;
  }

  if (STT_PROVIDER === 'openai') {
    if (!OPENAI_API_KEY) {
      sendJson(res, 503, { error: 'OpenAI STT provider is missing OPENAI_API_KEY' });
      return;
    }

    try {
      const result = await transcribeWithOpenAI(audioBytes, mimeType);
      sendJson(res, 200, {
        text: sanitizeTranscript(result.text || ''),
        provider: 'openai',
        model: OPENAI_STT_MODEL,
      });
    } catch {
      sendJson(res, 502, { error: 'OpenAI STT provider failed' });
    }
    return;
  }

  sendJson(res, 503, {
    error: 'STT provider is not configured',
    configured: false,
  });
}

async function transcribeWithOpenAI(audioBytes, mimeType) {
  const form = new FormData();
  const extension = extensionForAudioMimeType(mimeType);
  const blob = new Blob([audioBytes], { type: mimeType || 'audio/webm' });

  form.append('model', OPENAI_STT_MODEL);
  form.append('file', blob, `moodio-voice.${extension}`);
  form.append('response_format', 'json');

  const upstreamResp = await fetch(`${OPENAI_API_BASE_URL}/audio/transcriptions`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${OPENAI_API_KEY}`,
    },
    body: form,
  });

  const contentType = upstreamResp.headers.get('content-type') || '';
  const raw = await upstreamResp.text();

  if (!upstreamResp.ok) {
    console.warn('[gateway] OpenAI STT provider error:', upstreamResp.status, sanitizeForLog(raw));
    throw new Error('OpenAI STT provider failed');
  }

  if (contentType.includes('application/json')) {
    return JSON.parse(raw);
  }

  return { text: raw };
}

async function getBaiduToken() {
  if (baiduToken && Date.now() < baiduTokenExpiresAt) return baiduToken;

  const url = new URL('https://aip.baidubce.com/oauth/2.0/token');
  url.searchParams.set('grant_type', 'client_credentials');
  url.searchParams.set('client_id', BAIDU_TTS_API_KEY);
  url.searchParams.set('client_secret', BAIDU_TTS_SECRET_KEY);

  const resp = await fetch(url, { method: 'POST' });
  const data = await resp.json();
  if (!data.access_token) throw new Error('Failed to obtain Baidu TTS token');

  baiduToken = data.access_token;
  baiduTokenExpiresAt = Date.now() + Math.max(0, (Number(data.expires_in) - 432000) * 1000);
  return baiduToken;
}

function serveStaticOrIndex(req, res, url) {
  if (!['GET', 'HEAD'].includes(req.method || 'GET')) {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  const pathname = decodeURIComponent(url.pathname);
  const requested = normalize(pathname === '/' ? '/index.html' : pathname);
  let filePath = resolve(join(STATIC_DIR, requested));
  if (filePath !== STATIC_DIR && !filePath.startsWith(`${STATIC_DIR}/`)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    filePath = join(STATIC_DIR, 'index.html');
  }
  if (!existsSync(filePath)) {
    sendJson(res, 404, { error: 'Not found' });
    return;
  }

  const type = mimeType(filePath);
  res.writeHead(200, {
    'content-type': type,
    'cache-control': filePath.endsWith('index.html') ? 'no-store' : 'public, max-age=31536000, immutable',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  createReadStream(filePath).pipe(res);
}

function applySecurityHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin && FRONTEND_ORIGINS.includes(origin)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('access-control-allow-credentials', 'true');
    res.setHeader('vary', 'Origin');
  }
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('permissions-policy', 'microphone=(self), camera=(), geolocation=()');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader(
    'content-security-policy',
    "default-src 'self'; img-src 'self' https: data: blob:; media-src 'self' https: blob:; connect-src 'self' https:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self' data:;",
  );
}

function handleCors(req, res) {
  if (req.method !== 'OPTIONS') return false;
  res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type');
  res.writeHead(204);
  res.end();
  return true;
}

function setSessionCookie(res, neteaseCookie) {
  const sealed = seal(neteaseCookie);
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('set-cookie', `${SESSION_COOKIE}=${sealed}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`);
}

function clearSessionCookie(res) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('set-cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}

function readNeteaseSession(req) {
  const cookieSession = readCookie(req, SESSION_COOKIE);
  return cookieSession ? unseal(cookieSession) : '';
}

function extractNeteaseLoginCookie(payload, upstreamResp) {
  if (typeof payload?.cookie === 'string' && payload.cookie.trim()) {
    return payload.cookie;
  }

  const getSetCookie = upstreamResp.headers.getSetCookie?.bind(upstreamResp.headers);
  const setCookies = getSetCookie ? getSetCookie() : [];
  if (setCookies.length > 0) {
    return setCookies
      .map((item) => item.split(';')[0])
      .filter(Boolean)
      .join(';');
  }

  const rawSetCookie = upstreamResp.headers.get('set-cookie');
  if (rawSetCookie) {
    return rawSetCookie
      .split(/,(?=[^;,]+=)/)
      .map((item) => item.split(';')[0])
      .filter(Boolean)
      .join(';');
  }

  return '';
}

function seal(value) {
  const key = createHash('sha256').update(SESSION_SECRET).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64url');
}

function unseal(value) {
  try {
    const raw = Buffer.from(value, 'base64url');
    const key = createHash('sha256').update(SESSION_SECRET).digest();
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const encrypted = raw.subarray(28);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return '';
}

function isBlockedNcmParam(key) {
  return ['cookie', 'proxy', 'realIP', 'randomCNIP'].includes(key);
}

function stripSensitiveBodyParams(raw, contentType) {
  if (contentType.includes('application/json')) {
    try {
      const parsed = JSON.parse(raw.toString('utf8'));
      delete parsed.cookie;
      delete parsed.proxy;
      delete parsed.realIP;
      delete parsed.randomCNIP;
      return JSON.stringify(parsed);
    } catch {
      return raw;
    }
  }
  return raw;
}

async function readJson(req, maxBytes) {
  const raw = await readRequestBody(req, maxBytes);
  if (!raw.length) return {};
  return JSON.parse(raw.toString('utf8'));
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function checkRateLimit(ip, scope, limit, windowMs) {
  const now = Date.now();
  const key = `${scope}:${ip}`;
  const bucket = rateBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= limit;
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded) return forwarded.split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

function sanitizeTtsText(text) {
  return String(text).replace(/\s+/g, ' ').trim().slice(0, 2048);
}

function sanitizeTranscript(text) {
  return String(text).replace(/\s+/g, ' ').trim().slice(0, 1000);
}

function extensionForAudioMimeType(mimeType) {
  const normalized = String(mimeType || '').toLowerCase();
  if (normalized.includes('mp4')) return 'mp4';
  if (normalized.includes('mpeg') || normalized.includes('mp3')) return 'mp3';
  if (normalized.includes('wav')) return 'wav';
  if (normalized.includes('ogg')) return 'ogg';
  if (normalized.includes('m4a')) return 'm4a';
  if (normalized.includes('webm')) return 'webm';
  return 'webm';
}

function sanitizeForLog(text) {
  return String(text)
    .replace(/cookie=[^&\s]+/gi, 'cookie=<redacted>')
    .replace(/authorization:\s*bearer\s+[^\s]+/gi, 'authorization: bearer <redacted>')
    .replace(/client_secret=[^&\s]+/gi, 'client_secret=<redacted>')
    .replace(/access_token["']?\s*[:=]\s*["']?[^"',\s]+/gi, 'access_token=<redacted>');
}

function loadEnvFile(filePath) {
  if (!existsSync(filePath)) return;
  const content = readFileSync(filePath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    const key = match[1];
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

function splitList(value) {
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

function trimTrailingSlash(value) {
  return value.replace(/\/+$/, '');
}

function mimeType(filePath) {
  switch (extname(filePath)) {
    case '.html': return 'text/html; charset=utf-8';
    case '.js': return 'text/javascript; charset=utf-8';
    case '.css': return 'text/css; charset=utf-8';
    case '.json': return 'application/json; charset=utf-8';
    case '.svg': return 'image/svg+xml';
    case '.png': return 'image/png';
    case '.jpg':
    case '.jpeg': return 'image/jpeg';
    case '.webp': return 'image/webp';
    case '.mp3': return 'audio/mpeg';
    default: return 'application/octet-stream';
  }
}
