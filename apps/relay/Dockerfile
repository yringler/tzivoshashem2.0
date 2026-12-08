# Built by Cloud Run (`gcloud run deploy --source apps/relay`).
# dist/server.mjs must be prebuilt with `pnpm -F @th/relay build`; it has no runtime dependencies.
FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json ./
COPY dist/ ./dist/
USER node
EXPOSE 8080
CMD ["node", "dist/server.mjs"]
