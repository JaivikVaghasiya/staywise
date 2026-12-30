FROM node:22-alpine AS build
WORKDIR /app
COPY services/pricing-service/package.json ./
RUN npm install --no-audit --no-fund
COPY services/pricing-service/tsconfig.json ./
COPY services/pricing-service/src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY services/pricing-service/migrations ./migrations
COPY contracts/proto ./contracts/proto
EXPOSE 8084 50052
CMD ["node", "--import", "./dist/tracing.js", "dist/server.js"]
