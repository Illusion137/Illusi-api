FROM node:24-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit --no-fund

# Sources with normalized permissions: a local lib-origin copy can carry 0700 dirs, unreadable to `node`.
FROM node:24-bookworm-slim AS source
WORKDIR /app
COPY package.json tsconfig.json ./
COPY drizzle ./drizzle
COPY lib-origin ./lib-origin
COPY src ./src
RUN chmod -R a+rX,go-w /app

# curl-impersonate for the server's Genius lookups (lyrics/genius_server.ts through lib-origin's curl transport):
# a pinned lexiforest/curl-impersonate release, glibc build for this image's architecture (amd64 on the VPS, arm64 on
# the Pi), checksum-verified, only the binary kept and stripped (32 MB -> ~5 MB). It reads Debian's CA bundle path.
FROM node:24-bookworm-slim AS curl-impersonate
ARG CURL_IMPERSONATE_VERSION=v2.4.2
ARG CURL_IMPERSONATE_SHA256_AMD64=e188d0f777afe0f084371d51363fc5afa75d4131855b4cd465ff2ac5712829c3
ARG CURL_IMPERSONATE_SHA256_ARM64=edcb1cb8d218a7ed64bd23d6b769e6a1102d4bc8c15d6afac5b946261e0a339c
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl binutils && rm -rf /var/lib/apt/lists/* \
	&& case "$(dpkg --print-architecture)" in \
		amd64) arch=x86_64; sum="$CURL_IMPERSONATE_SHA256_AMD64" ;; \
		arm64) arch=aarch64; sum="$CURL_IMPERSONATE_SHA256_ARM64" ;; \
		*) echo "no curl-impersonate build for $(dpkg --print-architecture)"; exit 1 ;; \
	esac \
	&& curl -fsSLo /tmp/ci.tar.gz "https://github.com/lexiforest/curl-impersonate/releases/download/${CURL_IMPERSONATE_VERSION}/curl-impersonate-${CURL_IMPERSONATE_VERSION}.${arch}-linux-gnu.tar.gz" \
	&& echo "$sum  /tmp/ci.tar.gz" | sha256sum -c - \
	&& tar xzf /tmp/ci.tar.gz -C /tmp curl-impersonate \
	&& strip -o /usr/local/bin/curl-impersonate /tmp/curl-impersonate && rm /tmp/ci.tar.gz /tmp/curl-impersonate \
	&& /usr/local/bin/curl-impersonate -q --version | head -1

FROM node:24-bookworm-slim
ENV NODE_ENV=production
# ffmpeg converts every media upload to AAC .m4a and avatars to WebP (src/services/media/transcode.ts).
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/* \
	&& { ffmpeg -hide_banner -encoders | grep -qE "^ A.{5} aac " || { echo "ffmpeg lacks the aac encoder"; exit 1; }; } \
	&& { ffmpeg -hide_banner -encoders | grep -qE "^ V.{5} libwebp " || { echo "ffmpeg lacks the libwebp encoder (avatars)"; exit 1; }; }
COPY --from=curl-impersonate /usr/local/bin/curl-impersonate /usr/local/bin/curl-impersonate
COPY --from=curl-impersonate /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
# Server Genius uses it unless GENIUS_SERVER=off (or GENIUS_CURL_BIN= empties it).
ENV GENIUS_CURL_BIN=/usr/local/bin/curl-impersonate
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=source /app ./
RUN mkdir -p /data/media /data/analyzer_tmp && chown -R node:node /data
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION
USER node
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=20s --retries=3 \
	CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--import", "tsx", "src/index.ts"]
