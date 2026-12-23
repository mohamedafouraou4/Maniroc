# The machine Maniroc runs on in GitHub Codespaces (docs/DEVELOPMENT.md, "Testing online").
FROM docker.io/library/node:24-bookworm-slim AS node

FROM mcr.microsoft.com/devcontainers/base:ubuntu-24.04
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      bubblewrap ffmpeg fontconfig fonts-dejavu-core \
      python3-dev python3-venv build-essential pkg-config libcairo2-dev libpango1.0-dev \
      texlive-latex-base texlive-latex-recommended texlive-latex-extra texlive-pictures \
      texlive-science texlive-fonts-recommended cm-super dvisvgm preview-latex-style \
 && rm -rf /var/lib/apt/lists/*
