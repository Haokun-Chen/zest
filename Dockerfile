FROM node:24-alpine
WORKDIR /opt/zest
COPY public/ ./public/
COPY plan-check/meal.mjs ./plan-check/
COPY deploy/railway/server.mjs deploy/railway/direct.mjs deploy/railway/unlock.html ./deploy/railway/
USER node
ENV PORT=3000
EXPOSE 3000
CMD ["node","deploy/railway/server.mjs"]
