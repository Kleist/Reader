FROM node:22-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
ARG VITE_PREVIEW_PR_NUMBER=""
ARG VITE_PREVIEW_PR_TITLE=""
ARG VITE_COMMIT_SHA=""
ENV VITE_PREVIEW_PR_NUMBER=$VITE_PREVIEW_PR_NUMBER \
    VITE_PREVIEW_PR_TITLE=$VITE_PREVIEW_PR_TITLE \
    VITE_COMMIT_SHA=$VITE_COMMIT_SHA
RUN pnpm build && pnpm prune --prod

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/drizzle ./drizzle
USER node
EXPOSE 3000
CMD ["node", "dist/server/server/main.js"]
