import type { SchemaObject } from '@nestjs/swagger';
import { defaultNodeHardware, boardPinPolicy, containerStatusSchema } from '@growboss/contracts';

const uuid = (description: string): SchemaObject => ({
  type: 'string',
  format: 'uuid',
  description,
  example: '3ce85186-3ee6-4ec0-947b-1c33f73d4001',
});
const date = (description: string): SchemaObject => ({
  type: 'string',
  format: 'date-time',
  description,
  example: '2026-10-01T13:21:00.000Z',
});
const nullable = (schema: SchemaObject): SchemaObject => ({ ...schema, nullable: true });
export const reference = (name: string) => ({ $ref: `#/components/schemas/${name}` });
export const nullableReference = (name: string): SchemaObject => ({
  oneOf: [reference(name), { type: 'object', nullable: true, enum: [null] }],
});
export const arrayOf = (name: string): SchemaObject => ({ type: 'array', items: reference(name) });
const object = (properties: SchemaObject['properties'], required?: string[]): SchemaObject => ({
  type: 'object',
  properties,
  required: required ?? Object.keys(properties ?? {}),
});
const name: SchemaObject = {
  type: 'string',
  minLength: 1,
  maxLength: 120,
  description: 'Nichtleerer Name; führende und abschließende Leerzeichen werden entfernt.',
  example: 'Tomate #1',
};
const amount: SchemaObject = {
  type: 'integer',
  minimum: 1,
  maximum: 1000,
  description: 'Wassermenge in ml. Zusätzlich gelten die niedrigeren Grenzen des Pflanzenprofils.',
  example: 150,
};
const brightness: SchemaObject = {
  type: 'integer',
  minimum: 0,
  maximum: 100,
  description: 'Helligkeit in Prozent.',
  example: 80,
};
const time: SchemaObject = {
  type: 'string',
  pattern: '^([01]\\d|2[0-3]):[0-5]\\d$',
  description: 'Lokale Uhrzeit im Format HH:mm innerhalb der angegebenen Zeitzone.',
  example: '06:00',
};
export const measurementValues = [
  'soil_moisture',
  'temperature',
  'humidity',
  'water_level',
  'ec',
  'ph',
];
const plantFields = {
  id: uuid('UUID der Pflanze.'),
  name,
  species: { ...name, description: 'Art oder botanischer Name.', example: 'Solanum lycopersicum' },
  profileKey: {
    type: 'string',
    pattern: '^[A-Za-z0-9_-]{1,64}$',
    description: 'Schlüssel eines vorhandenen Profils aus GET /settings.',
    example: 'tomato',
  } as SchemaObject,
  nodeId: nullable(
    uuid(
      'UUID des zugewiesenen Datenbank-Nodes; nicht der MQTT-Schlüssel nodeKey. Null bedeutet ohne Zuweisung.',
    ),
  ),
  createdAt: date('Zeitpunkt der Anlage.'),
  updatedAt: date('Zeitpunkt der letzten Änderung.'),
  archivedAt: {
    ...nullable(date('Archivierungszeitpunkt; bei sichtbaren Pflanzen null.')),
    example: null,
  },
};
const plantInputFields = {
  name: plantFields.name,
  species: plantFields.species,
  profileKey: { ...plantFields.profileKey, default: 'tomato' },
  nodeId: plantFields.nodeId,
};
const scheduleFields = {
  enabled: {
    type: 'boolean',
    description:
      'Aktiviert die automatische Lichtplanung. Deaktivieren beendet die Planung, schaltet aber keinen bereits laufenden Aktor aus.',
    example: true,
  } as SchemaObject,
  startTime: time,
  endTime: {
    ...time,
    description:
      'Ende der Photoperiode, exklusiv. Muss von startTime abweichen; ein Zeitraum über Mitternacht ist erlaubt.',
    example: '22:00',
  },
  brightnessPercent: brightness,
  timezone: {
    type: 'string',
    maxLength: 100,
    description: 'Gültige IANA-Zeitzone. Sommer-/Winterzeit wird bei der Planung berücksichtigt.',
    example: 'Europe/Berlin',
  } as SchemaObject,
};
const condition = {
  ...object({
    measurement: {
      type: 'string',
      enum: ['soil_moisture'],
      description: 'V1 unterstützt die Bodenfeuchte.',
    },
    operator: { type: 'string', enum: ['lt'], description: 'Strikt kleiner als threshold.' },
    threshold: {
      type: 'number',
      minimum: 0,
      maximum: 100,
      description: 'Auslöseschwelle in Prozent.',
      example: 40,
    },
  }),
  additionalProperties: false,
};
const action = {
  ...object({
    type: {
      type: 'string',
      enum: ['irrigation.dispense'],
      description: 'Einzige automatische Aktion in V1.',
    },
    amountMl: amount,
  }),
  additionalProperties: false,
};
const ruleFields = {
  module: {
    type: 'string',
    enum: ['irrigation'],
    description: 'V1 unterstützt Bewässerungsregeln im Modul irrigation.',
  } as SchemaObject,
  name: { ...name, example: 'Bei trockener Erde bewässern' },
  enabled: {
    type: 'boolean',
    default: true,
    description: 'Aktiviert oder pausiert die Regel.',
    example: true,
  } as SchemaObject,
  condition,
  action,
  cooldownSeconds: {
    type: 'integer',
    minimum: 1,
    maximum: 604800,
    description:
      'Mindestabstand zwischen Auslösungen der Regel in Sekunden; die profilbasierte Bewässerungspause gilt zusätzlich.',
    example: 10800,
  } as SchemaObject,
};

/** OpenAPI metadata only. Runtime validation remains in the shared Zod contracts. */
export const openApiSchemas: Record<string, SchemaObject> = {
  NodeHardware: {
    ...object({
      soil: {
        ...object({
          enabled: {
            type: 'boolean',
            description: 'Bodenfeuchtesensor in der Firmware betreiben.',
            example: true,
          },
          pin: {
            type: 'integer',
            minimum: 0,
            maximum: 48,
            description: 'ADC1-Pin gemäß Board-Allowlist.',
            example: 34,
          },
          dryRaw: {
            type: 'integer',
            minimum: 0,
            maximum: 4095,
            example: 3000,
            description:
              'Ungemessener Vorschlagswert; für den tatsächlichen trockenen Sensor kalibrieren.',
          },
          wetRaw: {
            type: 'integer',
            minimum: 0,
            maximum: 4095,
            example: 1000,
            description: 'Nass-Endpunkt, muss sich vom Trocken-Endpunkt unterscheiden.',
          },
        }),
        additionalProperties: false,
      },
      tank: {
        ...object({
          enabled: {
            type: 'boolean',
            description: 'Analogen Tankfüllstandsensor betreiben.',
            example: true,
          },
          pin: { type: 'integer', minimum: 0, maximum: 48, example: 35 },
          emptyRaw: { type: 'integer', minimum: 0, maximum: 4095, example: 1000 },
          fullRaw: {
            type: 'integer',
            minimum: 0,
            maximum: 4095,
            example: 3000,
            description: 'Voll-Endpunkt; muss sich vom Leer-Endpunkt unterscheiden.',
          },
        }),
        additionalProperties: false,
      },
      pump: {
        ...object({
          enabled: {
            type: 'boolean',
            description:
              'Pumpenausgang in Firmware konfigurieren; benötigt einen aktivierten Tank-Sensor. Backend-Gerätefreigabe zusätzlich erforderlich.',
            example: true,
          },
          pin: { type: 'integer', minimum: 0, maximum: 48, example: 26 },
          activeHigh: {
            type: 'boolean',
            description: 'Relaispolarität: true bedeutet aktiver HIGH-Pegel.',
            example: true,
          },
          flowMlPerSecond: {
            type: 'number',
            minimum: 0,
            exclusiveMinimum: true,
            maximum: 100,
            example: 10,
            description: 'Kalibrierte Förderleistung in ml/s; Vorschlagswert ist ungemessen.',
          },
        }),
        additionalProperties: false,
      },
      light: {
        ...object({
          enabled: { type: 'boolean', example: true },
          pin: { type: 'integer', minimum: 0, maximum: 48, example: 27 },
          activeHigh: {
            type: 'boolean',
            example: true,
            description: 'Relaispolarität für den Lichtausgang.',
          },
        }),
        additionalProperties: false,
      },
    }),
    additionalProperties: false,
    example: defaultNodeHardware('esp32', true),
    description: `Öffentliche Hardwarekonfiguration. Nur aktivierte Pins werden betrieben und müssen eindeutig sein. Board-Allowlist für ADC/Outputs: ${JSON.stringify(boardPinPolicy)}. Vorschlagskalibrierungen ersetzen keine Messung.`,
  },
  NodeProvisionRequest: {
    ...object(
      {
        requestId: uuid(
          'Installationsweit eindeutiger Idempotenzschlüssel; derselbe Schlüssel liefert immer den ursprünglichen Node/Build. Für neue Builds neuen Schlüssel erzeugen.',
        ),
        displayName: { ...name, example: 'Grow-Einheit 02' },
        board: {
          type: 'string',
          enum: ['esp32', 'esp32c3', 'esp32s3'],
          description: 'Tatsächlich vorhandenes ESP32-Board auswählen.',
          example: 'esp32',
        },
        network: {
          ...object(
            {
              mode: { type: 'string', enum: ['wifi', 'hotspot'], example: 'wifi' },
              ssid: {
                type: 'string',
                minLength: 1,
                description:
                  'Bei wifi erforderlich, maximal 32 UTF-8-Bytes. Bei hotspot nicht senden.',
                example: 'Mein-WLAN',
              },
              password: {
                type: 'string',
                writeOnly: true,
                description:
                  'Bei wifi optional: leer/offen oder 8–63 druckbare ASCII-Zeichen. Bei hotspot nicht senden; private Daten des Pi-Dienstes werden verwendet.',
                example: 'beispiel123',
              },
              mqttHost: {
                type: 'string',
                maxLength: 253,
                description:
                  'Bei wifi: vom ESP32 erreichbarer DNS-Host oder IPv4 ohne Schema/Port. Ohne Eingabe muss NODE_MQTT_HOST eingerichtet sein; kein erfundener Standardhost. Bei hotspot nicht senden, dessen Hostadresse wird intern verwendet.',
                example: '192.168.1.10',
              },
              mqttPort: {
                type: 'integer',
                minimum: 1,
                maximum: 65535,
                description:
                  'Nur bei wifi optional; standardmäßig NODE_MQTT_PORT bzw. 1883. Bei hotspot nicht senden, der lokale Pi-Port wird intern verwendet.',
                example: 1883,
              },
            },
            ['mode'],
          ),
          additionalProperties: false,
        },
        hardware: {
          ...reference('NodeHardware'),
          description:
            'Optional; ohne Angabe alle Geräte auf boardspezifischen Pins deaktiviert. Bei Angabe alle vier Konfigurationen vollständig senden.',
        },
      },
      ['requestId', 'displayName', 'board', 'network'],
    ),
    additionalProperties: false,
  },
  NodePatch: {
    ...object({ displayName: { ...name, example: 'Grow-Einheit 02' } }),
    additionalProperties: false,
  },
  FirmwareBuild: {
    ...object({
      id: uuid('UUID des Firmware-Builds.'),
      nodeId: uuid('UUID des zugehörigen Nodes.'),
      board: { type: 'string', enum: ['esp32', 'esp32c3', 'esp32s3'], example: 'esp32' },
      status: {
        type: 'string',
        enum: ['QUEUED', 'BUILDING', 'READY', 'FAILED'],
        example: 'BUILDING',
        description:
          'Öffentlicher Auftragsstatus. READY bedeutet Archiv verfügbar, keinen bestätigten Flashvorgang.',
      },
      createdAt: date('Zeitpunkt der Anforderung.'),
      finishedAt: { ...nullable(date('Abschlusszeitpunkt für READY/FAILED.')), example: null },
      errorMessage: {
        type: 'string',
        nullable: true,
        example: null,
        description: 'Allgemeine Fehlerbeschreibung ohne interne Buildlogs oder Zugangsdaten.',
      },
      downloadUrl: {
        type: 'string',
        nullable: true,
        example: null,
        description: 'Lokale Downloadroute nur bei READY; ZIP enthält individuelle Zugangsdaten.',
      },
    }),
    additionalProperties: false,
  },
  ProvisionNodeResponse: {
    ...object({ node: reference('Node'), build: reference('FirmwareBuild') }),
    additionalProperties: false,
  },
  HotspotConfiguration: {
    ...object({
      ssid: {
        type: 'string',
        minLength: 1,
        description: 'SSID mit maximal 32 UTF-8-Bytes.',
        example: 'Growboss',
      },
      password: {
        type: 'string',
        minLength: 8,
        maxLength: 63,
        pattern: '^[\\x20-\\x7e]{8,63}$',
        writeOnly: true,
        description: 'Privates WPA-Passwort; wird nicht in REST-Statusantworten ausgegeben.',
        example: 'beispiel123',
      },
    }),
    additionalProperties: false,
  },
  HotspotStatus: {
    ...object({
      available: {
        type: 'boolean',
        example: false,
        description: 'Unterstützter, verbundener Pi-Hostdienst verfügbar.',
      },
      active: { type: 'boolean', example: false },
      ssid: { type: 'string', nullable: true, example: null },
      address: { type: 'string', nullable: true, example: null },
      message: {
        type: 'string',
        nullable: true,
        example: 'Der Raspberry-Pi-Dienst ist nicht verbunden.',
      },
    }),
    additionalProperties: false,
  },
  NodeSetup: {
    ...object({
      boards: {
        type: 'array',
        items: object({
          id: { type: 'string', enum: ['esp32', 'esp32c3', 'esp32s3'] },
          name: { type: 'string' },
        }),
        example: [
          { id: 'esp32', name: 'ESP32 DevKit / WROOM' },
          { id: 'esp32c3', name: 'ESP32-C3' },
          { id: 'esp32s3', name: 'ESP32-S3' },
        ],
      },
      builder: object({
        available: { type: 'boolean', example: true },
        message: { type: 'string', nullable: true, example: null },
      }),
      hotspot: reference('HotspotStatus'),
      mqtt: object({
        hostSuggestion: {
          type: 'string',
          example: '',
          description:
            'Konfigurierter erreichbarer Host; leer, wenn noch kein Host hinterlegt wurde.',
        },
        port: { type: 'integer', minimum: 1, maximum: 65535, example: 1883 },
      }),
    }),
    additionalProperties: false,
  },
  OnboardingState: {
    ...object({
      completed: {
        type: 'boolean',
        description: 'Die Einführung wurde für diese Installation abgeschlossen.',
        example: false,
      },
      completedAt: {
        ...nullable(
          date(
            'Zeitpunkt des ersten Abschlusses; vor dem Abschluss null. Wiederholtes Abschließen verändert ihn nicht.',
          ),
        ),
        example: null,
      },
    }),
    example: { completed: false, completedAt: null },
  },
  ErrorResponse: {
    ...object({
      error: object(
        {
          code: {
            type: 'string',
            description:
              'Stabiler maschinenlesbarer Fehlercode, z. B. NODE_OFFLINE oder VALIDATION_ERROR.',
            example: 'NODE_OFFLINE',
          },
          message: {
            type: 'string',
            description:
              'Laufzeitmeldung. Diese kann englisch sein; Clients sollten error.code auswerten.',
            example: 'The assigned node is currently offline.',
          },
          details: {
            type: 'object',
            description:
              'Optionale Zod-Validierungsdetails. Andere Fehler enthalten dieses Feld nicht.',
            properties: {
              formErrors: { type: 'array', items: { type: 'string' } },
              fieldErrors: {
                type: 'object',
                additionalProperties: { type: 'array', items: { type: 'string' } },
              },
            },
          },
        },
        ['code', 'message'],
      ),
    }),
    example: {
      error: { code: 'NODE_OFFLINE', message: 'The assigned node is currently offline.' },
    },
  },
  PlantInput: { ...object(plantInputFields, ['name', 'species']), additionalProperties: false },
  PlantPatch: {
    ...object({ ...plantInputFields, profileKey: { ...plantFields.profileKey } }, []),
    additionalProperties: false,
    description: 'Nur übergebene Felder werden geändert. nodeId: null entfernt die Zuweisung.',
  },
  PlantRecord: object(plantFields),
  PlantSummary: object({ id: plantFields.id, name: plantFields.name }),
  Plant: object({
    ...plantFields,
    node: nullableReference('Node'),
    latestReadings: {
      ...arrayOf('SensorReading'),
      description:
        'Je Messgröße der letzte Wert eines aktivierten Sensors. Auch alte Werte bleiben enthalten; timestamp gegen die konfigurierte Frischegrenze prüfen.',
    },
    lastIrrigation: nullableReference('IrrigationEvent'),
    lightState: nullableReference('LightState'),
  }),
  Device: object({
    id: uuid('UUID des Geräts.'),
    nodeId: uuid('UUID des zugehörigen Nodes.'),
    deviceKey: {
      type: 'string',
      description: 'MQTT-Gerätekennung innerhalb eines Nodes.',
      example: 'pump-01',
    },
    type: {
      type: 'string',
      description: 'Fachlicher Typ bzw. Fähigkeit.',
      example: 'irrigation.pump',
    },
    category: {
      type: 'string',
      enum: ['SENSOR', 'ACTUATOR'],
      description: 'Sensor oder Aktor.',
      example: 'ACTUATOR',
    },
    name: { ...name, example: 'Bewässerungspumpe' },
    enabled: {
      type: 'boolean',
      description:
        'Aktivierung durch den Betreiber. Neu entdeckte Aktoren sind zunächst deaktiviert.',
      example: true,
    },
    metadata: {
      type: 'object',
      additionalProperties: true,
      description: 'Gerätemetadaten, z. B. calibrationMlPerSecond.',
      example: { calibrationMlPerSecond: 10 },
    },
  }),
  DevicePatch: {
    ...object(
      {
        enabled: {
          type: 'boolean',
          description: 'Gerät freigeben oder deaktivieren.',
          example: true,
        },
        name,
        calibrationMlPerSecond: {
          type: 'number',
          minimum: 0,
          exclusiveMinimum: true,
          maximum: 1000,
          description:
            'Positive Pumpenförderleistung in ml/s. Daraus wird die begrenzte Pumpenlaufzeit berechnet.',
          example: 10,
        },
      },
      [],
    ),
    additionalProperties: false,
  },
  Node: object(
    {
      id: uuid('UUID des Datenbank-Nodes; wird in REST-Pfadparametern verwendet.'),
      nodeKey: {
        type: 'string',
        pattern: '^[A-Za-z0-9_-]{1,64}$',
        description: 'Stabile MQTT-Kennung; wird in Topics und MQTT-Payloads als nodeId verwendet.',
        example: 'GB-01',
      },
      displayName: { type: 'string', description: 'Anzeigename.', example: 'Grow-Einheit 01' },
      firmwareVersion: {
        type: 'string',
        nullable: true,
        description: 'Zuletzt gemeldete Firmwareversion.',
        example: '1.0.0',
      },
      lastSeenAt: nullable(date('Letzter lebender Kontakt aus Status oder frischer Telemetrie.')),
      status: {
        type: 'string',
        enum: ['ONLINE', 'OFFLINE', 'DEGRADED', 'UNKNOWN'],
        description:
          'ONLINE erfordert einen ausreichend frischen Kontakt. DEGRADED bedeutet eingeschränkt; nur ONLINE erlaubt Aktorcommands.',
      },
      capabilities: {
        type: 'array',
        items: { type: 'string' },
        description: 'Zuletzt gemeldete Fähigkeiten.',
        example: ['irrigation.moisture', 'irrigation.pump', 'lighting.light'],
      },
      board: {
        type: 'string',
        enum: ['esp32', 'esp32c3', 'esp32s3'],
        nullable: true,
        description:
          'Board der letzten angeforderten Firmware; keine Flashbestätigung. Bei ausschließlich entdeckten Nodes null.',
        example: null,
      },
      hardware: {
        ...nullableReference('NodeHardware'),
        description:
          'Letzte angeforderte öffentliche GPIO-/Kalibrierungskonfiguration; kein Nachweis der aktiven Firmware.',
        example: null,
      },
      createdAt: date('Zeitpunkt der Entdeckung.'),
      archivedAt: {
        ...nullable(
          date(
            'Entfernungsmarker; archivierte Nodes werden nicht von REST-Leseendpunkten ausgegeben.',
          ),
        ),
        example: null,
      },
      updatedAt: date('Letzte Änderung.'),
      devices: arrayOf('Device'),
      plant: {
        ...nullableReference('PlantSummary'),
        description:
          'Optionale Pflanzenzuweisung; die Node-Liste enthält id/name, Node-Details zusätzlich alle Pflanzenstammdaten.',
      },
      lightState: nullableReference('LightState'),
    },
    [
      'id',
      'nodeKey',
      'displayName',
      'firmwareVersion',
      'lastSeenAt',
      'status',
      'capabilities',
      'createdAt',
      'updatedAt',
      'devices',
    ],
  ),
  SensorReading: object({
    id: uuid('UUID des Messdatensatzes; zusammen mit timestamp der Primärschlüssel.'),
    timestamp: date('Messzeit laut Node; entscheidet über Historie und Frische.'),
    receivedAt: date('Zeitpunkt des Empfangs durch das Backend.'),
    nodeId: uuid('UUID des Nodes.'),
    deviceId: uuid('UUID des Sensors, nicht die MQTT-Gerätekennung.'),
    measurement: {
      type: 'string',
      enum: measurementValues,
      description: 'Messgröße.',
      example: 'soil_moisture',
    },
    value: {
      type: 'number',
      description: 'Gemessener Wert in der zugehörigen Einheit.',
      example: 47.3,
    },
    unit: {
      type: 'string',
      description: 'Einheit: percent, celsius, mS/cm oder pH.',
      example: 'percent',
    },
  }),
  IrrigationRequest: { ...object({ amountMl: amount }), additionalProperties: false },
  IrrigationEvent: object({
    id: uuid('UUID des Bewässerungsvorgangs.'),
    commandId: uuid('Korrelations-ID des MQTT-Commands.'),
    plantId: uuid('UUID der Pflanze.'),
    nodeId: uuid('UUID des physischen Nodes; Sicherheitslimits gelten nodeweit.'),
    requestedMl: {
      type: 'number',
      description: 'Reservierte bzw. angeforderte Menge, keine Ausführungsbestätigung.',
      example: 150,
    },
    actualMl: {
      type: 'number',
      nullable: true,
      description: 'Vom Node gemeldete Menge; bei noch unbekannter Abgabe null.',
      example: 148,
    },
    source: {
      type: 'string',
      enum: ['MANUAL', 'AUTOMATION', 'SCHEDULE', 'API'],
      description: 'Auslöser. POST /irrigate verwendet MANUAL.',
      example: 'MANUAL',
    },
    status: {
      type: 'string',
      enum: ['PENDING', 'SENT', 'COMPLETED', 'FAILED', 'TIMED_OUT'],
      description:
        'PENDING: reserviert. SENT: zum Versand vorgemerkt/gesendet, wartet auf Bestätigung. COMPLETED: bestätigt. FAILED/TIMED_OUT: fehlgeschlagen oder unbestätigt; eine Teilabgabe ist nicht ausgeschlossen.',
      example: 'COMPLETED',
    },
    startedAt: date('Beginn/Reservierung des Vorgangs.'),
    sentAt: {
      ...nullable(date('Zeitpunkt der Vormerkung zum Versand.')),
      example: '2026-10-01T13:21:00.100Z',
    },
    completedAt: {
      ...nullable(date('Zeitpunkt des Abschlusses oder Fehlers.')),
      example: '2026-10-01T13:21:15.000Z',
    },
    errorMessage: {
      type: 'string',
      nullable: true,
      description: 'Fehlermeldung bei gescheiterten oder abgelaufenen Vorgängen.',
      example: null,
    },
    maxDurationSeconds: {
      type: 'integer',
      description: 'Maximale Pumpenlaufzeit im gesendeten Command.',
      example: 45,
    },
    expiresAt: {
      ...date('Frist für eine gültige Node-Bestätigung.'),
      example: '2026-10-01T13:22:00.000Z',
    },
    ruleId: {
      ...nullable(uuid('UUID der auslösenden Regel; bei manueller Anforderung null.')),
      example: null,
    },
  }),
  LightScheduleInput: { ...object(scheduleFields), additionalProperties: false },
  LightSchedule: object({
    id: uuid('UUID des Lichtplans.'),
    plantId: uuid('UUID der Pflanze.'),
    ...scheduleFields,
    updatedAt: date('Zeitpunkt der letzten Änderung.'),
  }),
  LightRequest: {
    ...object({
      on: { type: 'boolean', description: 'Gewünschter Schaltzustand.', example: true },
      brightnessPercent: brightness,
    }),
    additionalProperties: false,
  },
  LightState: object({
    nodeId: uuid('UUID des Nodes.'),
    on: {
      type: 'boolean',
      description: 'Zuletzt angeforderter Schaltzustand; nur mit confirmedAt vom Node bestätigt.',
      example: true,
    },
    brightnessPercent: {
      ...brightness,
      description: 'Zuletzt angeforderte Helligkeit; beim Ausschalten auf 0 normalisiert.',
    },
    commandId: nullable(
      uuid(
        'ID des zuletzt angeforderten Lichtcommands; null bei ungültiger/unbekannter Bestätigung.',
      ),
    ),
    confirmedAt: nullable(
      date(
        'Zeitpunkt der Node-Bestätigung; null bedeutet unbekannt oder noch ausstehend. Wird bei Offline/Reboot zurückgesetzt.',
      ),
    ),
    updatedAt: date(
      'Zeitpunkt der Zustandsänderung; bei invalidiertem Zustand kann dies 1970-01-01 sein.',
    ),
  }),
  AutomationRuleInput: {
    ...object(ruleFields, ['module', 'name', 'condition', 'action', 'cooldownSeconds']),
    additionalProperties: false,
  },
  AutomationRulePatch: {
    ...object({ ...ruleFields, enabled: { ...ruleFields.enabled, default: undefined } }, []),
    additionalProperties: false,
    description:
      'Nur übergebene Felder werden ersetzt. condition/action müssen bei Übergabe vollständig sein.',
  },
  AutomationRule: object({
    id: uuid('UUID der Regel.'),
    plantId: uuid('UUID der Pflanze.'),
    ...ruleFields,
    lastTriggeredAt: nullable(
      date('Letzte erfolgreiche Auslösung oder zur Drosselung protokollierte Blockierung.'),
    ),
    createdAt: date('Zeitpunkt der Anlage.'),
    updatedAt: date('Zeitpunkt der letzten Änderung.'),
  }),
  AuditEvent: object({
    id: uuid('UUID des Auditeintrags.'),
    timestamp: date('Zeitpunkt des Ereignisses.'),
    module: { type: 'string', description: 'Fachmodul.', example: 'irrigation' },
    event: {
      type: 'string',
      description: 'Maschinenlesbarer Ereignisname.',
      example: 'action.confirmed',
    },
    plantId: nullable(uuid('Betroffene Pflanze.')),
    nodeId: nullable(uuid('Betroffener Node.')),
    commandId: nullable(uuid('Zugehöriger MQTT-Command.')),
    ruleId: nullable(uuid('Zugehörige Regel.')),
    details: {
      type: 'object',
      additionalProperties: true,
      description: 'Ereignisspezifische Informationen.',
      example: { success: true, actualMl: 148 },
    },
  }),
  Health: object({
    status: {
      type: 'string',
      enum: ['ok', 'degraded'],
      description: 'Gesamtzustand; bei unterbrochenem MQTT bleibt HTTP 200 möglich.',
      example: 'ok',
    },
    database: {
      type: 'string',
      enum: ['up', 'down'],
      description: 'Erreichbarkeit der Datenbank.',
      example: 'up',
    },
    timescale: {
      type: 'string',
      enum: ['enabled', 'unavailable'],
      description: 'Installation der TimescaleDB-Erweiterung.',
      example: 'enabled',
    },
    mqtt: {
      type: 'string',
      enum: ['connected', 'disconnected'],
      description: 'Aktuelle Verbindung des Backends zum Broker.',
      example: 'connected',
    },
    timestamp: date('Zeitpunkt der Prüfung.'),
  }),
  PlantProfile: object(
    {
      canDelete: {
        type: 'boolean',
        readOnly: true,
        description:
          'Eigenes Profil kann unter Beachtung aktiver Zuordnungen gelöscht werden. Standardprofile sind geschützt.',
      },
      key: {
        type: 'string',
        pattern: '^[A-Za-z0-9_-]{1,64}$',
        description: 'Profilschlüssel.',
        example: 'tomato',
      },
      name: {
        type: 'string',
        minLength: 1,
        maxLength: 120,
        description: 'Profilname.',
        example: 'Tomato',
      },
      irrigation: object({
        moisture: object({
          targetMin: {
            type: 'number',
            minimum: 0,
            maximum: 100,
            description: 'Unterer Feuchtezielwert in Prozent.',
            example: 40,
          },
          targetMax: {
            type: 'number',
            minimum: 0,
            maximum: 100,
            description: 'Oberer Feuchtezielwert in Prozent.',
            example: 65,
          },
        }),
        limits: object({
          maxPerCycleMl: {
            type: 'integer',
            minimum: 1,
            maximum: 1000,
            description: 'Maximale Menge je Vorgang in ml.',
            example: 250,
          },
          minimumIntervalMinutes: {
            type: 'integer',
            minimum: 1,
            description: 'Bewässerungspause in Minuten.',
            example: 180,
          },
          maxPerDayMl: {
            type: 'integer',
            minimum: 1,
            description: 'Nodeweites Limit im rollierenden 24-Stunden-Fenster.',
            example: 1000,
          },
        }),
      }),
      lighting: object({
        photoperiod: object({ start: time, end: { ...time, example: '22:00' } }),
        brightnessPercent: brightness,
      }),
      climate: object({
        temperature: object({
          min: { type: 'number', description: 'Untere Zieltemperatur in °C.', example: 18 },
          max: { type: 'number', description: 'Obere Zieltemperatur in °C.', example: 28 },
        }),
      }),
    },
    ['key', 'name', 'irrigation'],
  ),
  ContainerStatus: object({
    service: {
      type: 'string',
      enum: containerStatusSchema.shape.service.options,
      description: 'Growboss-Compose-Dienst.',
      example: 'growboss-api',
    },
    state: {
      type: 'string',
      enum: containerStatusSchema.shape.state.options,
      description: 'Dockerzustand; missing bedeutet noch nicht erstellt.',
      example: 'running',
    },
    health: {
      type: 'string',
      enum: containerStatusSchema.shape.health.options,
      description: 'Docker-Healthcheck; none bedeutet kein definierter Healthcheck.',
      example: 'healthy',
    },
    startedAt: nullable(date('Letzter echter Containerstart; null bei unbekanntem Start.')),
    uptimeSeconds: nullable({
      type: 'integer',
      minimum: 0,
      description: 'Laufzeit seit dem letzten Start; nur für tatsächlich laufende Container.',
      example: 3600,
    }),
    restartCount: nullable({
      type: 'integer',
      minimum: 0,
      description:
        'Automatische Neustartanzahl des aktuellen Containers; kein historisches Verfügbarkeitsprozent.',
      example: 0,
    }),
  }),
  ContainerMonitor: object({
    available: {
      type: 'boolean',
      description: 'Aktueller Dockerstatus ist verfügbar.',
      example: true,
    },
    reason: nullable({
      type: 'string',
      enum: ['not_configured', 'unreachable'],
      description: 'Grund bei fehlenden Monitordaten; sonst null.',
    }),
    checkedAt: date('Zeitpunkt des Dockerabrufs, UTC.'),
    containers: {
      ...arrayOf('ContainerStatus'),
      maxItems: 32,
      description: 'Growboss-Dienste, ohne Umgebungsvariablen, Secrets oder fremde Container.',
    },
  }),
  Settings: object({
    system: object({
      version: { type: 'string', example: '0.1.0', description: 'Softwareversion.' },
      environment: {
        type: 'string',
        enum: ['development', 'test', 'production'],
        description: 'Laufzeitumgebung.',
      },
      apiPort: { type: 'integer', example: 3001, description: 'API-Port.' },
      mqttConfigured: { type: 'boolean', description: 'MQTT-Konfiguration vorhanden.' },
      mqttHost: {
        type: 'string',
        example: 'growboss-mqtt',
        description: 'Brokerhostname ohne Zugangsdaten.',
      },
      timezone: {
        type: 'string',
        example: 'Europe/Berlin',
        description: 'Standardzeitzone; Lichtpläne besitzen eigene Zeitzonen.',
      },
      authentication: {
        type: 'string',
        enum: ['local-network-only'],
        description:
          'V1 besitzt keine API-Benutzerauthentifizierung und ist für ein vertrauenswürdiges lokales Netz vorgesehen.',
      },
    }),
    safety: object({
      nodeOfflineSeconds: {
        type: 'integer',
        example: 45,
        description: 'Maximales Kontaktalter für ONLINE.',
      },
      sensorFreshnessSeconds: {
        type: 'integer',
        example: 60,
        description: 'Maximales Alter sicherheitsrelevanter Sensorwerte.',
      },
      maxPumpDurationSeconds: {
        type: 'integer',
        example: 45,
        description: 'Obergrenze der Pumpenlaufzeit.',
      },
      commandTimeoutSeconds: {
        type: 'integer',
        example: 60,
        description: 'Frist für Command-Bestätigungen.',
      },
      tankEmptyThresholdPercent: {
        type: 'number',
        example: 5,
        description: 'Tankwert muss strikt über dieser Prozentgrenze liegen.',
      },
    }),
    profiles: arrayOf('PlantProfile'),
  }),
  RealtimeEvent: object(
    {
      type: {
        type: 'string',
        description:
          'Ereignistyp, z. B. telemetry, node.status, irrigation.updated, light.updated oder heartbeat.',
        example: 'irrigation.updated',
      },
      nodeId: uuid('Optionale UUID des betroffenen Nodes.'),
      plantId: uuid('Optionale UUID der betroffenen Pflanze.'),
      data: {
        description:
          'Ereignisspezifischer Inhalt: MQTT-Telemetrie, Datenbankobjekt oder eine Teiländerung. Für vollständige Ansichten REST erneut laden.',
        oneOf: [
          { type: 'object', additionalProperties: true },
          { type: 'array', items: {} },
          { type: 'string' },
          { type: 'number' },
          { type: 'boolean' },
        ],
      },
      timestamp: date(
        'Zeitstempel des Heartbeats; bei anderen Ereignissen nicht zwingend vorhanden.',
      ),
    },
    ['type'],
  ),
};

openApiSchemas.PlantProfileUpdate = {
  type: 'object',
  additionalProperties: false,
  properties: Object.fromEntries(
    Object.entries(openApiSchemas.PlantProfile!.properties ?? {}).filter(
      ([key]) => key !== 'key' && key !== 'canDelete',
    ),
  ),
  required: ['name', 'irrigation'],
};
