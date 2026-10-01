FROM eclipse-mosquitto:2.0.22
COPY infrastructure/mosquitto/mosquitto.conf /mosquitto/config/mosquitto.conf
COPY --chmod=755 infrastructure/mosquitto/entrypoint.sh /usr/local/bin/growboss-mqtt-entrypoint
COPY --chmod=755 infrastructure/mosquitto/healthcheck.sh /usr/local/bin/broker-healthcheck
# Credential setup initializes only writable volume ownership. The broker's
# user directive drops to Mosquitto's dedicated user after configuration loads.
ENTRYPOINT ["growboss-mqtt-entrypoint"]
CMD ["mosquitto", "-c", "/mosquitto/config/mosquitto.conf"]
