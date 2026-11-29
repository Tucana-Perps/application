# syntax=docker/dockerfile:1
# PriceLand keeper image. Build from the repository root (the keeper uses the pnpm workspace,
# its lockfile and rulebook/params):
#   docker build -f services/keeper/Dockerfile -t priceland-keeper .
# Only the built keeper and rulebook/params reach the final image; secrets come from env at runtime.

FROM node:22-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /repo
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter "@priceland/keeper..."
RUN pnpm --filter @priceland/keeper build \
 && pnpm --filter @priceland/keeper deploy --prod --legacy /out/services/keeper \
 && mkdir -p /out/rulebook \
 && cp -r rulebook/params /out/rulebook/params

FROM node:22-slim AS runtime
ENV NODE_ENV=production HEALTH_PORT=8080
WORKDIR /app
# dist/main.js finds rulebook/params by walking up from services/keeper/dist (or set PARAMS_FILE).
COPY --from=build --chown=root:root /out /app
USER node
EXPOSE 8080
CMD ["node", "services/keeper/dist/main.js"]
