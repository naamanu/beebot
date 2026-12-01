FROM node:24-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY *.mjs ./
# The deployer's state volume mounts here; owned by node so writes succeed.
RUN mkdir -p /data && chown node:node /data
USER node
CMD ["sh", "-c", "exec node ${SERVICE}.mjs"]
