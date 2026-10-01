FROM espressif/idf:v5.5.1
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 FIRMWARE_SOURCE=/opt/growboss/firmware BUILDER_DATA=/data IDF_CCACHE_ENABLE=0 CCACHE_DISABLE=1
RUN useradd --create-home --uid 10001 builder && mkdir /data && chown builder:builder /data
COPY firmware /opt/growboss/firmware
COPY tools/firmware-builder /opt/growboss/builder
RUN python /opt/growboss/builder/patch_sdk.py
USER builder
WORKDIR /opt/growboss/builder
EXPOSE 3012
CMD ["python", "server.py"]
