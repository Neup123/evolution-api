# Build Manager from its reviewed source rather than the historical embedded bundle.
FROM node:24-bookworm AS manager-builder
WORKDIR /manager
COPY ./manager/source-revision.pin /tmp/manager-source-revision
RUN revision="$(cat /tmp/manager-source-revision)" && \
    git clone --no-checkout https://github.com/Neup123/evolution-manager-v2.git . && \
    git checkout --detach "$revision" && \
    test "$(git rev-parse HEAD)" = "$revision"
RUN npm ci --no-audit --no-fund && \
    node --test scripts/test-mistakes-settings.mjs scripts/test-template-targets.mjs && \
    npm run build
RUN git rev-parse HEAD > /manager/dist/source-revision.txt

FROM node:24-alpine AS builder

RUN apk update && \
    apk add --no-cache git ffmpeg wget curl bash openssl

WORKDIR /evolution

COPY ./package*.json ./
COPY ./tsconfig.json ./
COPY ./tsup.config.ts ./
COPY ./scripts/patch-libsignal-logging.mjs ./scripts/patch-libsignal-logging.mjs
COPY ./scripts/patch-baileys-stable-pairing.mjs ./scripts/patch-baileys-stable-pairing.mjs
COPY ./scripts/patch-baileys-business-catalog.mjs ./scripts/patch-baileys-business-catalog.mjs
COPY ./scripts/patch-minio-query-decoder.mjs ./scripts/patch-minio-query-decoder.mjs
COPY ./scripts/patch-minio-notification-parser.mjs ./scripts/patch-minio-notification-parser.mjs
COPY ./scripts/check-baileys-runtime-versions.mjs ./scripts/check-baileys-runtime-versions.mjs

RUN npm ci --silent && \
    node scripts/check-baileys-runtime-versions.mjs

COPY ./src ./src
COPY ./public ./public
COPY ./docs ./docs
COPY ./prisma ./prisma
COPY --from=manager-builder /manager/dist ./manager/dist
COPY ./manager/source-revision.pin ./manager/source-revision.pin
COPY ./.env.example ./.env
COPY ./runWithProvider.js ./
COPY ./scripts/deploy-database.mjs ./scripts/deploy-database.mjs
COPY ./scripts/prepare-mysql-migration-tree.mjs ./scripts/prepare-mysql-migration-tree.mjs
COPY ./scripts/check-mysql-migration-history.mjs ./scripts/check-mysql-migration-history.mjs

COPY ./Docker ./Docker

RUN chmod +x ./Docker/scripts/* && dos2unix ./Docker/scripts/*

RUN ./Docker/scripts/generate_database.sh

RUN npm run build

FROM node:24-alpine AS final

ARG APP_VERSION=development
ARG SOURCE_REVISION=unknown

LABEL org.opencontainers.image.version="$APP_VERSION"
LABEL org.opencontainers.image.revision="$SOURCE_REVISION"

RUN apk update && \
    apk add tzdata ffmpeg bash openssl

ENV TZ=America/Sao_Paulo
ENV DOCKER_ENV=true
ENV APP_VERSION="$APP_VERSION"
ENV SOURCE_REVISION="$SOURCE_REVISION"

WORKDIR /evolution

COPY --from=builder /evolution/package.json ./package.json
COPY --from=builder /evolution/package-lock.json ./package-lock.json

COPY --from=builder /evolution/node_modules ./node_modules
COPY --from=builder /evolution/dist ./dist
COPY --from=builder /evolution/prisma ./prisma
COPY --from=builder /evolution/manager ./manager
COPY --from=builder /evolution/public ./public
COPY --from=builder /evolution/docs ./docs
COPY --from=builder /evolution/.env ./.env
COPY --from=builder /evolution/Docker ./Docker
COPY --from=builder /evolution/runWithProvider.js ./runWithProvider.js
COPY --from=builder /evolution/scripts/deploy-database.mjs ./scripts/deploy-database.mjs
COPY --from=builder /evolution/scripts/prepare-mysql-migration-tree.mjs ./scripts/prepare-mysql-migration-tree.mjs
COPY --from=builder /evolution/scripts/check-mysql-migration-history.mjs ./scripts/check-mysql-migration-history.mjs
COPY --from=builder /evolution/scripts/check-baileys-runtime-versions.mjs ./scripts/check-baileys-runtime-versions.mjs
COPY --from=builder /evolution/tsup.config.ts ./tsup.config.ts

ENV DOCKER_ENV=true

EXPOSE 8080

ENTRYPOINT ["/bin/bash", "-c", ". ./Docker/scripts/deploy_database.sh && npm run start:prod" ]
