# Koko 채팅 서버 컨테이너 (Render / Fly.io / 일반 VPS 공용)
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.js ./
ENV PORT=8080
EXPOSE 8080
CMD ["node", "server.js"]
