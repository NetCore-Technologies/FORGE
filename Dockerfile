FROM node:24-alpine AS runtime

ENV NODE_ENV=production \
    FORGE_CONTAINER=1

WORKDIR /opt/forge

COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node bin/ ./bin/
COPY --chown=node:node src/ ./src/
COPY --chown=node:node README.md ./
COPY --chown=node:node docs/LICENSE ./LICENSE

RUN node ./bin/forge.js --version \
    && node ./bin/forge.js --help >/dev/null \
    && mkdir -p /workspace \
    && chown node:node /workspace

WORKDIR /workspace
USER node:node

LABEL org.opencontainers.image.title="FORGE" \
      org.opencontainers.image.description="Local-first developer workbench CLI" \
      org.opencontainers.image.source="https://github.com/NetCore-Technologies/FORGE" \
      org.opencontainers.image.licenses="MIT"

ENTRYPOINT ["node", "/opt/forge/bin/forge.js"]
CMD ["--help"]
