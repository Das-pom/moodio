import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const renderPort = process.env.PORT || '8787';
const ncmPort = process.env.NCM_INTERNAL_PORT || '3000';
const ncmHost = '127.0.0.1';

process.env.NODE_ENV = process.env.NODE_ENV || 'production';
process.env.HOST = ncmHost;
process.env.PORT = ncmPort;
process.env.NCM_API_BASE_URL = `http://${ncmHost}:${ncmPort}`;

const ncmEntrypoint = new URL('../../NeteaseCloudMusicApi/app.js', import.meta.url);
await import(ncmEntrypoint.href);
await waitForHttp(`http://${ncmHost}:${ncmPort}`, 30_000);

process.env.PORT = renderPort;
process.env.MOODIO_GATEWAY_HOST = process.env.MOODIO_GATEWAY_HOST || '0.0.0.0';
process.env.MOODIO_GATEWAY_PORT = renderPort;
process.env.MOODIO_STATIC_DIR = process.env.MOODIO_STATIC_DIR || 'dist';

const gatewayEntrypoint = new URL('./gateway.mjs', import.meta.url);
await import(gatewayEntrypoint.href);

async function waitForHttp(url, timeoutMs) {
  const startedAt = Date.now();
  let lastError = null;

  while (Date.now() - startedAt < timeoutMs) {
    try {
      const resp = await fetch(url);
      if (resp.status < 500) return;
      lastError = new Error(`HTTP ${resp.status}`);
    } catch (err) {
      lastError = err;
    }
    await delay(500);
  }

  const file = fileURLToPath(ncmEntrypoint);
  throw new Error(`NeteaseCloudMusicApi did not start from ${file}: ${lastError?.message || 'timeout'}`);
}
