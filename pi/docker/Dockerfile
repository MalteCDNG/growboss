# The release already contains a static musl executable and compressed assets.
FROM scratch
COPY --chmod=0555 growboss-pi /growboss-pi
COPY --chown=1000:1000 web/dist/ /web/
COPY --chown=1000:1000 docker/data/ /data/
ENV GROWBOSS_BIND=0.0.0.0:3000 GROWBOSS_DB=/data/growboss.sqlite \
    NODE_CREDENTIALS_DIR=/nodes GROWBOSS_WEB=/web
USER 1000:1000
WORKDIR /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["/growboss-pi", "--healthcheck"]
ENTRYPOINT ["/growboss-pi"]
