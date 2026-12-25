FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY server.js ./
RUN mkdir /data && chown node /data
USER node
ENV PORT=8080 STATE_FILE=/data/rooms.json
CMD ["node", "server.js"]
