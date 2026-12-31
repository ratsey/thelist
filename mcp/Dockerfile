FROM node:24-alpine

WORKDIR /app
COPY package.json index.js client.js service.js ./

ENV PORT=8787
EXPOSE 8787

CMD ["node", "index.js", "--http"]
