# syntax=docker/dockerfile:1
# One Cloud Run service: the Next.js server listens on 8080.
# Development default only. Delivery requires an approved base-image digest.
# The base is Alpine: the runtime stage upgrades its packages with apk.
ARG NODE_BASE_IMAGE=node:22-alpine

FROM ${NODE_BASE_IMAGE} AS web-deps
WORKDIR /src
ENV PUPPETEER_SKIP_DOWNLOAD=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM ${NODE_BASE_IMAGE} AS web-builder
WORKDIR /src
ENV BUILD_TARGET=docker
ENV NEXT_TELEMETRY_DISABLED=1
ENV PUPPETEER_SKIP_DOWNLOAD=1
COPY --from=web-deps /src/node_modules ./node_modules
COPY . .
RUN npm run build

FROM ${NODE_BASE_IMAGE} AS runtime
WORKDIR /app/web
# No browser in the image: Word is the export format, and Debian's chromium
# carries critical CVEs that block the platform attestation.
COPY --from=web-builder /src/.next/standalone ./
COPY --from=web-builder /src/.next/static ./.next/static
COPY --from=web-builder /src/public ./public
COPY --from=web-builder /src/src/data ./src/data
COPY docker-entrypoint.mjs /usr/local/bin/docker-entrypoint.mjs
# The base's Alpine packages are upgraded to their latest fixes: a pinned base digest keeps the
# packages it was built with, and the scan reports every CVE fixed since then.
# The runtime runs `node server.js` and nothing else, so the package managers the base image
# carries (npm, npx, corepack, yarn), each with dependencies and findings of its own, are removed.
# The runtime user can write only the Next cache; the rest of the image stays root-owned.
RUN apk upgrade --no-cache \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg \
  && mkdir -p .next/cache && chown -R node:node .next/cache
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=8080 \
    HOSTNAME=0.0.0.0 \
    HOME=/tmp
USER node
EXPOSE 8080
ENTRYPOINT ["node", "/usr/local/bin/docker-entrypoint.mjs"]
CMD ["node", "server.js"]
