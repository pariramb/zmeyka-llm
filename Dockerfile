FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
ENV PORT=8000 NODE_ENV=production
EXPOSE 8000
CMD ["node", "src/server.js"]
