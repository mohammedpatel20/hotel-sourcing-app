# Build context = repo root.
FROM node:24-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && corepack enable
WORKDIR /repo
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY apps/ig-runner/package.json apps/ig-runner/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter @hsa/worker...
COPY . .
CMD ["pnpm", "--filter", "@hsa/worker", "start"]
