# Solves genius.com's Cloudflare challenge for the API's on-demand Genius lookups (src/services/lyrics/genius_clearance.ts):
# headful Chromium under Xvfb, driven by patchright (Playwright with the automation leaks patched out).
# Debian's chromium package (amd64 and arm64) instead of a downloaded browser: patchright-core only drives it.
FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium xvfb fonts-liberation ca-certificates \
	&& rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server.mjs entrypoint.sh ./
ENV CHROMIUM_PATH=/usr/bin/chromium PORT=8790 NODE_ENV=production
USER node
EXPOSE 8790
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
	CMD ["node", "-e", "fetch('http://127.0.0.1:8790/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# Run with an init (compose: `init: true`) to reap Chromium's exited processes.
CMD ["./entrypoint.sh"]
