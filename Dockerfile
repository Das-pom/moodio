FROM node:22-bookworm-slim

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=7860
ENV MOODIO_GATEWAY_HOST=0.0.0.0
ENV MOODIO_STATIC_DIR=dist

COPY NeteaseCloudMusicApi/package*.json ./NeteaseCloudMusicApi/
RUN cd NeteaseCloudMusicApi \
  && npm ci --omit=dev --ignore-scripts \
  && npm cache clean --force

COPY moodio/package*.json ./moodio/
RUN cd moodio \
  && npm ci \
  && npm cache clean --force

COPY NeteaseCloudMusicApi ./NeteaseCloudMusicApi
COPY moodio ./moodio

RUN cd moodio \
  && npm run build \
  && npm prune --omit=dev

EXPOSE 7860

CMD ["node", "moodio/server/render-start.mjs"]
