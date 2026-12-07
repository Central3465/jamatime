# JamTime server + web app, for Railway (or any container host).
#
#   docker build -t jamtime .
#   docker run -p 8787:8787 -v jamtime-data:/data -e DATABASE_URL=file:/data/jamtime.sqlite jamtime
#
# node:sqlite needs Node 22.13 or newer.

# ---- build: install everything and build the web app into dist/
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY scripts ./scripts
RUN npm ci
COPY . .
RUN npm run build

# ---- runtime: production dependencies, the server and the built app
FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    NODE_NO_WARNINGS=1 \
    PORT=8787 \
    JAMTIME_STATIC=dist \
    DATABASE_URL=file:/data/jamtime.sqlite
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY server ./server
COPY src/core ./src/core
COPY --from=build /app/dist ./dist
EXPOSE 8787
CMD ["npx", "tsx", "server/index.ts"]
