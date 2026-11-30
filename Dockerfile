FROM node:22-slim
WORKDIR /app
COPY package.json server.js ./
COPY public ./public
COPY scripts ./scripts
RUN mkdir -p /data
ENV NODE_ENV=production DATA_DIR=/data PORT=3000 TRUST_PROXY=1
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
