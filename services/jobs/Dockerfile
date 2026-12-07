FROM node:22-alpine AS builder
RUN corepack enable
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/schema/package.json packages/schema/
COPY packages/typescript-config/package.json packages/typescript-config/
COPY packages/eslint-config/package.json packages/eslint-config/
COPY services/jobs/package.json services/jobs/
RUN pnpm install --frozen-lockfile --filter @workspace/jobs...
COPY packages/typescript-config packages/typescript-config
COPY packages/schema packages/schema
COPY services/jobs services/jobs
RUN pnpm --filter @workspace/schema build && pnpm --filter @workspace/jobs build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/schema ./packages/schema
COPY --from=builder /app/services/jobs ./services/jobs
WORKDIR /app/services/jobs
USER node
EXPOSE 8080
CMD ["node", "dist/index.js", "delivery-cleanup"]
