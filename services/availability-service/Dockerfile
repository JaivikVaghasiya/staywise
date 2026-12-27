FROM node:22-alpine AS build
WORKDIR /app
COPY services/availability-service/package.json ./
RUN npm install
COPY services/availability-service/tsconfig.json ./
COPY services/availability-service/src ./src
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY services/availability-service/package.json ./
RUN npm install --omit=dev
COPY --from=build /app/dist ./dist
COPY services/availability-service/migrations ./migrations
COPY contracts/proto ./contracts/proto
EXPOSE 8083 50051
CMD ["node", "dist/server.js"]
