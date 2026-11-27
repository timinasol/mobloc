FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npx tsc -p . && npm prune --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY migrations ./migrations
# simulador da Meta, usado só no modo demonstração
COPY scripts ./scripts
# pasta de mídia: o volume nomeado herda o dono 'node' na primeira criação
RUN mkdir -p /data/media && chown node:node /data/media
ENV STORAGE_DIR=/data/media
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
