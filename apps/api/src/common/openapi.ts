import { applyDecorators, INestApplication } from '@nestjs/common';
import {
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  DocumentBuilder,
  ReferenceObject,
  SchemaObject,
  SwaggerModule,
} from '@nestjs/swagger';
import { openApiSchemas, reference } from './openapi-schemas';

export const apiTags = {
  plants: 'Pflanzen',
  nodes: 'Nodes und Geräte',
  readings: 'Messdaten und Historie',
  irrigation: 'Bewässerung',
  automation: 'Automationen',
  lighting: 'Licht',
  settings: 'Einstellungen',
  system: 'System und Betrieb',
  realtime: 'Echtzeit',
  onboarding: 'Ersteinrichtung',
  provisioning: 'Node-Einrichtung und Firmware',
  hotspot: 'Raspberry-Pi-Hotspot',
};
const tags = [
  [
    apiTags.provisioning,
    'Nodes mit privaten MQTT-Zugangsdaten provisionieren und individuelle Firmware-Builds verfolgen.',
  ],
  [
    apiTags.hotspot,
    'Optionalen Raspberry-Pi-Hostdienst abfragen und sein WLAN konfigurieren; keine öffentliche Passwortausgabe.',
  ],
  [apiTags.plants, 'Pflanzen anlegen, zuordnen, ändern und mit erhaltener Historie archivieren.'],
  [
    apiTags.nodes,
    'Per MQTT entdeckte Nodes, Fähigkeiten und Geräte. REST verwendet UUIDs; MQTT verwendet nodeKey.',
  ],
  [
    apiTags.readings,
    'Gespeicherte Messwerte und Vorgangshistorie. Telemetrie wird über MQTT empfangen, nicht über einen REST-Schreibendpunkt.',
  ],
  [
    apiTags.irrigation,
    'Begrenzte Wassermengen sicher anfordern und den bestätigten Ausführungsstatus verfolgen.',
  ],
  [apiTags.automation, 'Validierte Bodenfeuchteregeln mit Cooldown und allen Bewässerungssperren.'],
  [apiTags.lighting, 'Zeitpläne in lokalen Zeitzonen sowie begrenzte Schalt- und Dimmcommands.'],
  [apiTags.settings, 'Lesbare Systemkonfiguration und Pflanzenprofile ohne Geheimnisse.'],
  [apiTags.system, 'Betriebsbereitschaft und Prometheus-Metriken.'],
  [apiTags.realtime, 'Server-Sent Events für Änderungen und Heartbeats.'],
  [
    apiTags.onboarding,
    'Persistenter Status der einmaligen Einführung; weitere Einrichtung verwendet die vorhandenen Pflanzen-, Geräte- und Lichtplan-Endpunkte.',
  ],
];
const errorDescriptions: Record<number, string> = {
  400: 'Ungültige UUID, Eingabe, JSON-Struktur oder fachlich unzulässiger Konfigurationswert.',
  404: 'Die angeforderte Ressource wurde nicht gefunden; archivierte Pflanzen werden wie nicht vorhandene behandelt.',
  409: 'Die Änderung oder Aktion ist wegen eines Konflikts oder einer Sicherheitssperre nicht möglich.',
  413: 'Der JSON-Request überschreitet das Limit von 32 KiB.',
  429: 'Anfragelimit überschritten: je IP und Minute 600 lesende bzw. 60 schreibende Anfragen. Retry-After gibt die Wartezeit in Sekunden an.',
  500: 'Unerwarteter interner Fehler. Geheimnisse und technische Interna werden nicht im Response offengelegt.',
  503: 'Ein benötigter externer Dienst ist nicht erreichbar, nicht eingerichtet oder bestätigt die Anfrage nicht rechtzeitig. Bei MQTT-Aktorcommands kann die Zustellung ungewiss sein.',
};
const errorMessages: Record<string, string> = {
  VALIDATION_ERROR: 'The request is invalid.',
  PLANT_NOT_FOUND: 'The plant was not found.',
  NODE_NOT_FOUND: 'The node was not found.',
  DEVICE_NOT_FOUND: 'The device was not found.',
  RULE_NOT_FOUND: 'The automation rule was not found.',
  NODE_NOT_ASSIGNED: 'Assign a node to this plant before irrigation.',
  NODE_OFFLINE: 'The assigned node is currently offline.',
  COMMAND_PENDING: 'An irrigation command is already awaiting confirmation.',
  CONFLICT: 'The resource already exists or the node is assigned to another plant.',
  PAYLOAD_TOO_LARGE: 'The request body exceeds the size limit.',
  RATE_LIMIT_EXCEEDED: 'Too many requests. Retry shortly.',
  INTERNAL_ERROR: 'An unexpected server error occurred.',
  MQTT_PUBLISH_FAILED: 'The MQTT broker is unavailable.',
  FIRMWARE_BUILDER_UNAVAILABLE: 'The firmware builder is unavailable.',
  FIRMWARE_DOWNLOAD_UNAVAILABLE: 'The firmware archive is unavailable.',
  FIRMWARE_BUILD_NOT_FOUND: 'The firmware build was not found.',
  FIRMWARE_BUILD_NOT_READY: 'The firmware archive is not ready.',
  NODE_NOT_MANAGED: 'This node has no usable private credentials. Provision a new node instead.',
  REQUEST_ID_CONFLICT: 'This requestId belongs to a different provisioning request.',
  HOST_AGENT_UNAVAILABLE: 'Der Raspberry-Pi-Dienst ist nicht verbunden.',
  NODE_ASSIGNED: 'Unassign this node from its plant before removing it.',
  FIRMWARE_BUILD_PENDING: 'Wait for the active firmware build before removing the node.',
  NODE_CREDENTIALS_UNAVAILABLE: 'Private node credentials could not be revoked safely.',
};
function errorExample(status: number, code: string) {
  return {
    error: {
      code,
      message: errorMessages[code] ?? 'The request could not be processed.',
      ...(status === 400 && code === 'VALIDATION_ERROR'
        ? { details: { formErrors: ['The request contains an invalid value.'], fieldErrors: {} } }
        : {}),
    },
  };
}
export function ApiErrors(errors: Record<number, string[]> = {}, rateLimited = true) {
  const statuses: Record<number, string[]> = { 500: ['INTERNAL_ERROR'], ...errors };
  if (rateLimited) statuses[429] = ['RATE_LIMIT_EXCEEDED'];
  return applyDecorators(
    ...Object.entries(statuses).map(([status, codes]) =>
      ApiResponse({
        status: Number(status),
        description: `${errorDescriptions[Number(status)]} Fehlercodes: ${codes.join(', ')}.`,
        content: {
          'application/json': {
            schema: reference('ErrorResponse'),
            example: errorExample(Number(status), codes[0] ?? 'INTERNAL_ERROR'),
          },
        },
        ...(Number(status) === 429
          ? {
              headers: {
                'Retry-After': {
                  description: 'Sekunden bis zum Ende des aktuellen Limitfensters.',
                  schema: { type: 'integer', minimum: 1 },
                },
              },
            }
          : {}),
      }),
    ),
  );
}
export function ApiEndpoint(
  summary: string,
  description: string,
  tag: string,
  schema?: SchemaObject | ReferenceObject,
  status = 200,
  example?: unknown,
) {
  return applyDecorators(
    ApiTags(tag),
    ApiOperation({ summary, description }),
    ...(schema || status === 204
      ? [
          ApiResponse({
            status,
            description:
              status === 204
                ? 'Erfolgreich; der Response enthält keinen Body.'
                : status === 201
                  ? 'Ressource erfolgreich angelegt.'
                  : status === 202
                    ? 'Anforderung angenommen. Den asynchronen Status über den dokumentierten Statusendpunkt bzw. die Historie verfolgen.'
                    : 'Erfolgreiche Antwort.',
            ...(schema ? { schema } : {}),
            ...(example === undefined ? {} : { example }),
          }),
        ]
      : []),
  );
}
export function ApiResourceId(description: string) {
  return ApiParam({
    name: 'id',
    required: true,
    description,
    schema: { type: 'string', format: 'uuid' },
    example: '3ce85186-3ee6-4ec0-947b-1c33f73d4001',
  });
}
export function ApiInput(name: string, description: string, example: unknown) {
  return ApiBody({
    required: true,
    description,
    schema: reference(name),
    examples: { beispiel: { summary: 'Beispielanfrage', value: example } },
  });
}
export function createOpenApiDocument(app: INestApplication) {
  const builder = new DocumentBuilder()
    .setTitle('Growboss API · Lokale Pflanzensteuerung')
    .setVersion('0.1.0')
    .setDescription(
      [
        'REST-Schnittstelle für Pflanzen, MQTT-Nodes, Messwerte, Bewässerung und Licht. Die Server-Software entscheidet über eine begrenzte Aktion; der ESP32 prüft zusätzlich seine lokalen Sicherheitsgrenzen.',
        '**Adressierung:** REST verwendet UUIDs aus der Datenbank. In MQTT-Topics und MQTT-Payloads wird der stabile `nodeKey` (z. B. `GB-01`) als `nodeId` verwendet. Fähigkeiten und Befehle nutzen die funktionalen Namensräume `irrigation`, `lighting`, `climate` und `nutrients`; Node-Firmware und Backend müssen dasselbe Protokoll verwenden.',
        '**Sicherheit:** V1 besitzt keine API-Benutzerauthentifizierung und ist nur für ein vertrauenswürdiges lokales Netz vorgesehen. CORS erlaubt konfigurierte Origins. JSON-Requests sind auf 32 KiB begrenzt; je IP/Minute gelten 600 Lese- und 60 Schreibanfragen. `/health`, `/metrics` und OPTIONS sind vom Anfragelimit ausgenommen.',
        '**Aktorcommands:** HTTP 202 bestätigt eine angenommene Anforderung, nicht die physische Ausführung. Den endgültigen Zustand über die Historie oder `/events` nachladen. Pumpenmenge, Laufzeit, Cooldown, Tankfrische, Gerätestatus und nodeweite Limits werden serverseitig geprüft. Ungewisse, fehlgeschlagene und abgelaufene Bewässerungen bleiben konservativ im rollierenden 24-Stunden-Budget reserviert.',
        '**Datenfrische:** `latestReadings` enthält die letzten bekannten Werte, auch wenn sie veraltet sind. Für aktuelle Anzeigen `timestamp`, `lastSeenAt` und `/settings.safety` beachten. Licht ist nur mit gesetztem `confirmedAt` bestätigt.',
        '**Umfang V1:** Telemetrie und Device Discovery kommen über MQTT. Benutzerverwaltung, Login, Profilbearbeitung, Klimaaktorsteuerung und automatische Nährstoffdosierung besitzen noch keine REST-Endpunkte. `/settings` ist ausschließlich lesbar. Fehlercodes sind stabil; Laufzeit-Fehlermeldungen können englisch sein.',
        'Swagger UI: `/docs` · OpenAPI-JSON: `/docs-json`.',
      ].join('\n\n'),
    );
  for (const [name, description] of tags) if (name) builder.addTag(name, description);
  const document = SwaggerModule.createDocument(app, builder.build(), {
    autoTagControllers: false,
  });
  document.components = {
    ...document.components,
    schemas: { ...document.components?.schemas, ...openApiSchemas },
  };
  return document;
}
