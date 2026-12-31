FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY lib ./lib
COPY scripts/deepside2-cloud-worker.mjs scripts/deepside2-cloud-worker-config.mjs scripts/deepside2-hosted-coordinator-wake.mjs scripts/deepside2-preview-worker.mjs scripts/deepside2-preview-worker-thread.mjs scripts/deepside2-preview-worker-runner.mjs scripts/deepside2-preview-worker-loop.mjs scripts/deepside2-preview-worker-utils.mjs scripts/deepside2-finder-worker-thread.mjs scripts/deepside2-finder-worker-runner.mjs scripts/deepside2-ts-loader.mjs ./scripts/
USER node
CMD ["node", "--experimental-transform-types", "scripts/deepside2-cloud-worker.mjs"]
