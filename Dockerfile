FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3 python3-venv python3-pil && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/yt-dlp && /opt/yt-dlp/bin/pip install --no-cache-dir 'yt-dlp[default]==2026.12.06'
ENV PATH="/opt/yt-dlp/bin:${PATH}"
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN npx --yes pnpm@11.25.0 install --prod --frozen-lockfile --ignore-scripts
COPY scripts/ scripts/
RUN node scripts/patch-baileys-newsletter.mjs
COPY src/ src/
COPY db/ db/
COPY public/ public/
COPY operator/ operator/
USER node
ENV HOST=0.0.0.0
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "--env-file-if-exists=.env", "scripts/start.mjs"]

