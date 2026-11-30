# Vanik: the voice billing app (the same code as the Android app), served as a web app.
# docker compose up  ->  http://localhost:8080
FROM nginx:1.27-alpine
COPY app/www /usr/share/nginx/html
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY docker/vanik-config.sh /docker-entrypoint.d/40-vanik-config.sh
RUN chmod +x /docker-entrypoint.d/40-vanik-config.sh
EXPOSE 80
