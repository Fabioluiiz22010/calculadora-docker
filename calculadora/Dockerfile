FROM node:20-alpine

LABEL org.opencontainers.image.source="https://github.com/Fabioluiiz22010/calculadora-docker" \
      org.opencontainers.image.description="API de calculadora com cache Redis e métricas Prometheus"

WORKDIR /app
ENV NODE_ENV=production

# versão da imagem, preenchida pelo GitHub Actions (aparece em /health e nas métricas)
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server.js ./

# roda como usuário sem privilégios
USER node

EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://localhost:3000/health || exit 1

CMD ["node", "server.js"]
