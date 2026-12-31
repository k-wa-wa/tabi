FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY public ./public
ENV NODE_ENV=production
USER 65532:65532
EXPOSE 8080 8082
CMD ["node", "src/main.ts"]
