# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

# @spec PLATFORM-OPS-001, PLATFORM-OPS-002
# ─── Stage 1: build (compile native better-sqlite3, build Next standalone) ────
# Debian trixie = glibc, matching the distroless runtime below. Both stages
# must stay on the same Debian release so the native addons compiled here
# (better-sqlite3, sharp/libvips) link against the runtime's glibc.
FROM node:26-trixie-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS builder
WORKDIR /app

# Toolchain for node-gyp (better-sqlite3 compiles from source).
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Install deps against the lockfile for reproducibility.
COPY package.json package-lock.json .npmrc ./
RUN npm ci

# Build the app (also compiles the Serwist service worker).
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# Pre-create the data dir owned by the distroless nonroot uid (65532).
RUN mkdir -p /data && chown 65532:65532 /data

# ─── Stage 2: runtime (distroless, non-root) ──────────────────────────────────
# The 3-day-delayed, signature-verified copy of Google's distroless Node 26
# (Debian 13) image that chainringlabs/base-images publishes under `aged`:
# gcr.io gives Renovate no release date to wait on. The Node major is part of
# the image name, so a major bump needs that image added to base-images first.
FROM ghcr.io/chainringlabs/base/nodejs26-debian13:aged@sha256:13e3ac17e2911d238622fea7808a7a161ba6b33a41e542ded6e399387e1dbc84 AS runner
WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/data

# Next standalone server + traced node_modules (includes native better-sqlite3).
COPY --from=builder --chown=65532:65532 /app/.next/standalone ./
COPY --from=builder --chown=65532:65532 /app/.next/static ./.next/static
COPY --from=builder --chown=65532:65532 /app/public ./public
# Next's standalone tracer copies sharp's JS + sharp.node but misses the
# sibling libvips shared object (@img/sharp-libvips-linux-x64/lib/*.so) that the
# addon dlopen()s at runtime — yielding ERR_DLOPEN_FAILED for libvips-cpp.so.
# Copy the full sharp + @img trees so the addon and its libvips lib travel
# together. (Builder is glibc x64, matching the distroless runtime ABI.)
COPY --from=builder --chown=65532:65532 /app/node_modules/sharp ./node_modules/sharp
COPY --from=builder --chown=65532:65532 /app/node_modules/@img ./node_modules/@img
# Migrations must be present at runtime cwd (instrumentation.ts applies them).
COPY --from=builder --chown=65532:65532 /app/drizzle ./drizzle
# Writable data volume, owned by the nonroot user.
COPY --from=builder --chown=65532:65532 /data /data

USER 65532:65532
VOLUME ["/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

# Distroless entrypoint is `node`; run the standalone server.
CMD ["server.js"]
