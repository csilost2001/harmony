FROM node:26-alpine AS builder
# npm を最新にそろえる (Harmony の package-lock.json と同じ系統。古い npm だと lock の libc の欄が消える)
# 層の cache が効くと、古い npm のまま残ることがある。作り直すときは docker build --pull --no-cache
RUN npm install -g npm@latest
WORKDIR /build
COPY package*.json ./
# AI を呼ぶ部品 (@harmony/ai-client) を使うときは、次の行のコメントを外す (npm ci の前に vendor/ の tgz が要る)
# COPY vendor ./vendor
RUN npm ci
COPY . .
# @orm prisma
RUN mkdir -p public .next prisma
# @end-orm
# @orm typeorm
RUN mkdir -p public .next data
# @end-orm
# @orm prisma
RUN npx prisma generate 2>/dev/null || true
# @end-orm
RUN npm run build
# 画面の /api/* の渡し先は、build のときに決まる (next.config の rewrites が process.env.API_URL を読む)
ARG API_URL=http://127.0.0.1:3001
ENV API_URL=$API_URL
# 画面の設定は next.config.mjs (.js も可)。TypeScript の設定は断る: 本番の npm ci --omit=dev では typescript が入らず、next start が読めない
RUN for f in next.config.ts next.config.mts next.config.cts; do test ! -e "$f" || { echo "$f は使えません。next.config.mjs に書き直してください (本番の依存に typescript が無く、next start が読めないため)" >&2; exit 1; }; done
RUN npx next build

FROM node:26-alpine
WORKDIR /app
# next.config は .mjs / .js (無くてもよい。package*.json があるので COPY は失敗しない)
COPY --from=builder /build/package*.json /build/next.config.* ./
# AI を呼ぶ部品 (@harmony/ai-client) を使うときは、次の行のコメントを外す (npm ci の前に vendor/ の tgz が要る)
# COPY --from=builder /build/vendor ./vendor
RUN npm ci --omit=dev
COPY --from=builder /build/dist ./dist
COPY --from=builder /build/.next ./.next
COPY --from=builder /build/public ./public
# @orm prisma
COPY --from=builder /build/prisma ./prisma
# 本番の node_modules には Prisma Client が無いので、ここで作る (prisma は dependencies に入れておく)
RUN npx prisma generate
RUN mkdir -p data
# @end-orm
# @orm typeorm
RUN mkdir -p data
# @end-orm
EXPOSE 3001
CMD ["node", "dist/src/main"]
