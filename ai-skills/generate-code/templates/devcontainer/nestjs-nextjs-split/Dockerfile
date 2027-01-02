# server (NestJS) と web (Next.js) が別の package.json を持つ形。build の文脈はこの Dockerfile のあるフォルダ (server/ と web/ の親)。
# 段: server (本番) / tools (開発用の依存を含む。種の流し込みなど) / web (本番)
FROM node:26-alpine AS server-build
# npm を最新にそろえる (Harmony の package-lock.json と同じ系統。古い npm だと lock の libc の欄が消える)
# 層の cache が効くと、古い npm のまま残ることがある。作り直すときは docker compose build --pull --no-cache
RUN npm install -g npm@latest
WORKDIR /build
COPY server/package*.json ./
# @orm prisma
# package.json の postinstall が prisma generate を呼ぶ形でも通るよう、schema を先に置く
COPY server/prisma ./prisma
# @end-orm
# AI を呼ぶ部品 (@harmony/ai-client) を使うときは、次の行のコメントを外す (npm ci の前に vendor/ の tgz が要る)
# COPY server/vendor ./vendor
RUN npm ci
COPY server/ ./
# @orm prisma
RUN npx prisma generate
# @end-orm
RUN npm run build

FROM server-build AS tools
CMD ["sh", "-c", "echo 'docker compose --profile tools run --rm tools <コマンド> の形で使う'"]

FROM node:26-alpine AS server
RUN npm install -g npm@latest
WORKDIR /app
COPY server/package*.json ./
# @orm prisma
COPY server/prisma ./prisma
# @end-orm
# AI を呼ぶ部品 (@harmony/ai-client) を使うときは、次の行のコメントを外す (npm ci の前に vendor/ の tgz が要る)
# COPY server/vendor ./vendor
RUN npm ci --omit=dev
# @orm prisma
# 本番の node_modules には Prisma Client が無いので、ここで作る (prisma は dependencies に入れておく)
RUN npx prisma generate
# @end-orm
COPY --from=server-build /build/dist ./dist
RUN mkdir -p data
ENV NODE_ENV=production
EXPOSE 3001
CMD ["node", "dist/src/main"]

FROM node:26-alpine AS web-build
RUN npm install -g npm@latest
WORKDIR /build
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
# /api/* の転送先は build のときに決まる (next.config.mjs の rewrites)
ARG API_URL=http://server:3001
ENV API_URL=$API_URL
RUN mkdir -p public && npm run build

FROM node:26-alpine AS web
RUN npm install -g npm@latest
WORKDIR /app
COPY web/package*.json ./
RUN npm ci --omit=dev
COPY --from=web-build /build/.next ./.next
COPY --from=web-build /build/public ./public
COPY --from=web-build /build/next.config.mjs ./
ENV NODE_ENV=production
EXPOSE 3000
CMD ["npx", "next", "start", "-H", "0.0.0.0", "-p", "3000"]
