FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production
ENV DATA_DIR=/data
ENV DATABASE_FILE=/data/jobadoodledoo.sqlite

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server.js ./
COPY lib ./lib
COPY scripts ./scripts
COPY public ./public

RUN mkdir -p /data && chown -R node:node /data /app

ARG APP_BUILD_SHA
ENV APP_BUILD_SHA=$APP_BUILD_SHA

USER node
EXPOSE 3000

CMD ["node", "server.js"]
