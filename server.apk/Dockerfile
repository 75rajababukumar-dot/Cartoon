FROM node:20-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json index.js ./
ENV DATA_DIR=/data
EXPOSE 3000
CMD ["node", "index.js"]
