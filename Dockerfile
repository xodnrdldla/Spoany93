FROM node:22-slim
WORKDIR /app
COPY package.json server.js ./
COPY public ./public
COPY scripts ./scripts
# 데이터(회원/예약)는 /data 에 저장됩니다. 반드시 영구 디스크(볼륨)를 연결하세요.
RUN mkdir -p /data && chown -R node:node /data /app
ENV NODE_ENV=production DATA_DIR=/data PORT=3000 TRUST_PROXY=1
VOLUME /data
EXPOSE 3000
USER node
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
