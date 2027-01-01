FROM node:24-alpine
WORKDIR /opt/zest
COPY public/ ./public/
COPY plan-check/meal.mjs plan-check/oauth.mjs plan-check/vault.mjs plan-check/transfer.mjs ./plan-check/
COPY deploy/railway/server.mjs deploy/railway/direct.mjs deploy/railway/link.mjs deploy/railway/storage.mjs deploy/railway/unlock.html ./deploy/railway/
# The entry point prepares the attached volume, then drops privileges before listening.
ENV PORT=3000
EXPOSE 3000
CMD ["node","deploy/railway/server.mjs"]
