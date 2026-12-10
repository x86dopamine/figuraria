FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN npx --yes pnpm@11.25.0 install --prod --frozen-lockfile --ignore-scripts
COPY src/ src/
COPY db/ db/
COPY public/ public/
COPY operator/ operator/
USER node
ENV HOST=0.0.0.0
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "src/server.ts"]
