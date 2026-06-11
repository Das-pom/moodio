# MooDio Deployment

## Render backend

Create a Render Web Service from the `前端` directory.

- Build command: `cd NeteaseCloudMusicApi && npm ci && cd ../moodio && npm ci && npm run build`
- Start command: `cd moodio && node server/render-start.mjs`
- Health check path: `/health`

Required environment variables:

- `NODE_ENV=production`
- `DEEPSEEK_API_KEY`
- `BAIDU_TTS_API_KEY`
- `BAIDU_TTS_SECRET_KEY`
- `MOODIO_SESSION_SECRET`
- `CORS_ALLOW_ORIGIN=https://<your-netlify-site>.netlify.app`

Default expected Render URL:

```text
https://moodio-gateway.onrender.com
```

If Render creates a different service URL, update every `https://moodio-gateway.onrender.com` target in `netlify.toml`.

Verify Render:

```bash
curl https://moodio-gateway.onrender.com/health
curl https://moodio-gateway.onrender.com/tts/health
curl 'https://moodio-gateway.onrender.com/api/search?keywords=test&limit=1'
curl 'https://moodio-gateway.onrender.com/api/cloud?proxy=http://example.com&cookie=abc'
```

The last command must return `404 Endpoint is not allowed`.

## Netlify frontend

Create a Netlify site with base directory:

```text
前端/moodio
```

Netlify reads `netlify.toml` automatically.

- Build command: `npm run build`
- Publish directory: `dist`
- Do not add DeepSeek or Baidu secrets to Netlify.

Verify Netlify:

```bash
curl https://<your-netlify-site>.netlify.app/
curl 'https://<your-netlify-site>.netlify.app/api/search?keywords=test&limit=1'
curl https://<your-netlify-site>.netlify.app/tts/health
curl 'https://<your-netlify-site>.netlify.app/api/cloud?proxy=http://example.com&cookie=abc'
```

After Netlify production deploy, update Render `CORS_ALLOW_ORIGIN` to the final Netlify URL and redeploy Render.
