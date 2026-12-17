FROM espressif/idf:v5.5.1
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 FIRMWARE_SOURCE=/opt/growboss/firmware \
    BUILDER_DATA=/data BUILDER_JOBS=1 IDF_CCACHE_ENABLE=0 CCACHE_DISABLE=1
WORKDIR /opt/growboss/builder
# Cache the SDK patch independently from the application and test sources.
COPY tools/firmware-builder/patch_sdk.py ./
RUN python patch_sdk.py && useradd --no-log-init --create-home --uid 10001 builder \
    && install -d -m 0700 -o builder -g builder /data
# Use explicit paths even for a streamed context without Dockerfile.dockerignore.
COPY firmware/CMakeLists.txt firmware/sdkconfig.defaults /opt/growboss/firmware/
COPY firmware/main/CMakeLists.txt firmware/main/growboss.c firmware/main/protocol.c firmware/main/protocol.h firmware/main/safety.c firmware/main/safety.h /opt/growboss/firmware/main/
COPY --chmod=755 tools/firmware-builder/bin/ninja ./bin/ninja
COPY tools/firmware-builder/server.py ./
COPY firmware/tests/protocol_test.c firmware/tests/safety_test.c /opt/growboss/firmware/tests/
COPY tools/firmware-builder/test_builder.py tools/firmware-builder/test_components.py tools/firmware-builder/smoke_compile.py ./
USER builder
EXPOSE 3012
CMD ["python", "server.py"]
