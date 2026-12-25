FROM node:20-alpine

WORKDIR /app

COPY package.json server.js ./

ENV NODE_ENV=production
ENV PORT=8000

EXPOSE 8000

CMD ["node", "server.js"]
