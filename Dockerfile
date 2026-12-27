# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY vite.config.ts tsconfig.json songs.json index.html phone.html ./
COPY src ./src
COPY public ./public
# BuildKit ignores secret changes when looking up cached layers.
ARG RELEASE_RUN
RUN --mount=type=secret,id=ANALYTICS_HTML,env=ANALYTICS_HTML \
    npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 MOVE_DATA=/data
RUN mkdir -p /data/library && chown -R node:node /data
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json songs.json ./
COPY src/server ./src/server
COPY src/types.ts src/track.ts ./src/
USER node
EXPOSE 3000
VOLUME /data
CMD ["node", "src/server/index.ts"]
