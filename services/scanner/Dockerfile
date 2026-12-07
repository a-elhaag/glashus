# Build from the repository root:
#   docker build -f services/scanner/Dockerfile -t glashus-scanner .
FROM node:22-bookworm-slim AS builder
RUN corepack enable
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/typescript-config/package.json packages/typescript-config/
COPY packages/eslint-config/package.json packages/eslint-config/
COPY packages/crypto/package.json packages/crypto/
COPY services/scanner/package.json services/scanner/
RUN pnpm install --frozen-lockfile --filter @workspace/scanner...

COPY packages/typescript-config packages/typescript-config
COPY packages/crypto packages/crypto
COPY services/scanner services/scanner
RUN cd packages/crypto && ./node_modules/.bin/tsc -p tsconfig.build.json
RUN cd services/scanner && ./node_modules/.bin/tsc -p tsconfig.build.json

FROM node:22-bookworm-slim AS runner
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates clamav clamav-daemon clamav-freshclam clamdscan \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /var/lib/clamav \
  && chown -R clamav:clamav /var/lib/clamav

COPY services/scanner/clamd.conf services/scanner/freshclam.conf /etc/clamav/
COPY --chmod=755 services/scanner/entrypoint.sh /usr/local/bin/entrypoint.sh

ENV NODE_ENV=production
WORKDIR /app
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/services/scanner ./services/scanner
COPY --from=builder /app/packages/crypto ./packages/crypto
WORKDIR /app/services/scanner

USER clamav
ENTRYPOINT ["entrypoint.sh"]
CMD ["selftest"]
