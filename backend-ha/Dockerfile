FROM node:20-alpine
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY server.js ./
VOLUME ["/app/data"]
EXPOSE 8788
CMD ["node", "server.js"]
