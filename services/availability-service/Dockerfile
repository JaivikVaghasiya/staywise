FROM node:22-alpine AS build
WORKDIR /app
COPY services/availability-service/package.json ./
RUN npm install --no-audit --no-fund
COPY services/availability-service/tsconfig.json ./
COPY services/availability-service/src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY services/availability-service/migrations ./migrations
COPY contracts/proto ./contracts/proto
EXPOSE 8083 50051
CMD ["node", "--import", "./dist/tracing.js", "dist/server.js"]
