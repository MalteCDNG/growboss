import { Controller, Get, Inject, MessageEvent, Res, Sse } from '@nestjs/common';
import { ApiProduces, ApiResponse } from '@nestjs/swagger';
import type { Response } from 'express';
import type { Observable } from 'rxjs';
import { PrismaService } from './infrastructure/prisma.service';
import { MqttService } from './infrastructure/mqtt.service';
import { MetricsService } from './infrastructure/metrics.service';
import { RealtimeService } from './infrastructure/realtime.service';
import { ConfigService } from './infrastructure/config.service';
import { ApiEndpoint, ApiErrors, apiTags } from './common/openapi';
import { reference } from './common/openapi-schemas';

@Controller()
export class SystemController {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(MqttService) private readonly mqtt: MqttService,
    @Inject(MetricsService) private readonly metrics: MetricsService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}
  @Get('health')
  @ApiEndpoint(
    'Betriebszustand prüfen',
    'Prüft Datenbank, TimescaleDB-Erweiterung und die MQTT-Verbindung. HTTP 200 kann status: degraded enthalten, wenn ausschließlich MQTT unterbrochen ist. HTTP 503 wird bei nicht erreichbarer Datenbank oder in production bei fehlender TimescaleDB-Erweiterung zurückgegeben; der Body bleibt dann ein Health-Objekt und besitzt keine error-Hülle. In development/test ist gewöhnliches PostgreSQL zulässig. Der Endpunkt ist vom Anfragelimit ausgenommen.',
    apiTags.system,
    reference('Health'),
  )
  @ApiResponse({
    status: 503,
    description:
      'Datenbank nicht erreichbar oder TimescaleDB in production nicht verfügbar. Der Body enthält weiterhin den Betriebszustand.',
    schema: reference('Health'),
  })
  @ApiErrors({}, false)
  async health(@Res({ passthrough: true }) response: Response) {
    let database = 'up';
    let timescale = 'unavailable';
    try {
      const extensions = await this.db.$queryRaw<
        { enabled: boolean }[]
      >`SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'timescaledb') AS enabled`;
      timescale = extensions[0]?.enabled ? 'enabled' : 'unavailable';
    } catch {
      database = 'down';
      response.status(503);
    }
    if (this.config.value.nodeEnv === 'production' && timescale !== 'enabled') response.status(503);
    return {
      status:
        database === 'up' &&
        this.mqtt.connected &&
        (timescale === 'enabled' || this.config.value.nodeEnv !== 'production')
          ? 'ok'
          : 'degraded',
      database,
      timescale,
      mqtt: this.mqtt.connected ? 'connected' : 'disconnected',
      timestamp: new Date().toISOString(),
    };
  }
  @Get('metrics')
  @ApiEndpoint(
    'Prometheus-Metriken exportieren',
    'Liefert den Prometheus-Text-Export mit API-Anfragen und Latenz, MQTT-Nachrichten, Online-Nodes, gespeicherten Messwerten, Bewässerungscommands/-fehlern und Prozessmetriken. Dieser Endpunkt enthält Betriebsmetriken, keine Pflanzen-Zeitreihen. Für Pflanzenwerte GET /plants/:id/readings verwenden. Der Endpunkt ist vom Anfragelimit ausgenommen.',
    apiTags.system,
  )
  @ApiProduces('text/plain; version=0.0.4; charset=utf-8')
  @ApiResponse({
    status: 200,
    description: 'Prometheus-Textformat.',
    content: {
      'text/plain; version=0.0.4; charset=utf-8': {
        schema: { type: 'string' },
        example:
          '# HELP growboss_nodes_online Online nodes\n# TYPE growboss_nodes_online gauge\ngrowboss_nodes_online 1\n',
      },
    },
  })
  @ApiErrors({}, false)
  async metricsEndpoint(@Res() response: Response): Promise<void> {
    response.type(this.metrics.registry.contentType).send(await this.metrics.registry.metrics());
  }
  @Sse('events')
  @ApiEndpoint(
    'Änderungen als SSE empfangen',
    'Öffnet einen dauerhaften Server-Sent-Events-Stream. Normale SSE-Nachrichten tragen ein JSON-Objekt im data-Feld; der Ereignistyp steht in data.type, nicht in einem benannten SSE-event-Feld. Änderungen umfassen telemetry, node.status, plant.created/updated/deleted, irrigation.updated/failed, light.updated und light.schedule.updated. nodeId/plantId sind optional; data kann eine Teiländerung sein. Alle 15 Sekunden wird ein heartbeat mit timestamp gesendet. Änderungsnachrichten können retry: 3000 ms enthalten. Es gibt keine Filter, dauerhafte Replay-Historie oder Last-Event-ID-Wiederaufnahme. Nach einem Reconnect aktuelle REST-Daten erneut laden. Die Verbindung sollte mit EventSource geöffnet werden; Swagger eignet sich primär zum Lesen der Streambeschreibung.',
    apiTags.realtime,
  )
  @ApiProduces('text/event-stream')
  @ApiResponse({
    status: 200,
    description:
      'Fortlaufender SSE-Textstream; jedes data-JSON entspricht RealtimeEvent. Der Body endet erst bei Verbindungsende.',
    content: {
      'text/event-stream': {
        schema: { type: 'string', description: 'SSE-Frames, keine einzelne JSON-Antwort.' },
        example: 'data: {"type":"heartbeat","timestamp":"2026-10-01T13:21:00.000Z"}\n\n',
      },
    },
  })
  @ApiErrors()
  events(): Observable<MessageEvent> {
    return this.realtime.stream();
  }
}
