FROM node:22-alpine AS build
WORKDIR /app
COPY services/pricing-service/package.json ./
RUN npm install
COPY services/pricing-service/tsconfig.json ./
COPY services/pricing-service/src ./src
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY services/pricing-service/package.json ./
RUN npm install --omit=dev
COPY --from=build /app/dist ./dist
COPY services/pricing-service/migrations ./migrations
COPY contracts/proto ./contracts/proto
EXPOSE 8084 50052
CMD ["node", "dist/server.js"]
