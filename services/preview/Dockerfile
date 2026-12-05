# Build from the repository root:
#   docker build -f services/preview/Dockerfile -t glashus-preview .
FROM node:22-bookworm-slim AS builder
RUN corepack enable
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/typescript-config/package.json packages/typescript-config/
COPY packages/eslint-config/package.json packages/eslint-config/
COPY packages/schema/package.json packages/schema/
COPY services/preview/package.json services/preview/
RUN pnpm install --frozen-lockfile --filter @workspace/preview...

COPY packages/typescript-config packages/typescript-config
COPY packages/schema packages/schema
COPY services/preview services/preview
RUN cd packages/schema && ./node_modules/.bin/tsc
RUN cd services/preview && ./node_modules/.bin/tsc

FROM node:22-bookworm-slim AS runner
# Writer, Calc and Impress without a desktop. The fonts keep layouts close to
# the original (Calibri, Cambria, Arial) and cover Arabic and other scripts.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui \
    fontconfig fonts-liberation fonts-crosextra-carlito fonts-crosextra-caladea \
    fonts-noto-core \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
WORKDIR /app
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/schema ./packages/schema
COPY --from=builder /app/services/preview ./services/preview
WORKDIR /app/services/preview

# Office files are untrusted, so nothing here runs as root.
USER node
EXPOSE 8080
CMD ["node", "dist/index.js"]
