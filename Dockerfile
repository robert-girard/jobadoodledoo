FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production
ENV DATA_DIR=/data

COPY package.json ./
COPY server.js ./
COPY public ./public

RUN mkdir -p /data && chown -R node:node /data /app

USER node
EXPOSE 3000

CMD ["node", "server.js"]
