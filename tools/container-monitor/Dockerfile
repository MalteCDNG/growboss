FROM node:24-bookworm-slim
WORKDIR /opt/growboss
COPY tools/container-monitor/server.mjs ./server.mjs
EXPOSE 3013
CMD ["node", "server.mjs"]
