FROM node:24-alpine
ENV NODE_ENV=production DATA_DIR=/data PORT=8420
WORKDIR /app
COPY package.json LICENSE ./
COPY src ./src
COPY public ./public
# Readable by the app even if the files were private to one account on the computer that built this.
RUN chmod -R a+rX /app && mkdir /data && chown node:node /data && chmod 700 /data
USER node
VOLUME /data
EXPOSE 8420
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "src/server.js"]
