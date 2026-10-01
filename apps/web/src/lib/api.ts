export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const translations: Record<string, string> = {
  NODE_OFFLINE: 'Der zugewiesene Node ist offline. Bewässerung ist gesperrt.',
  DEVICE_NOT_FOUND: 'An diesem Node wurde kein passender Aktor gefunden.',
  DEVICE_DISABLED: 'Das angeforderte Gerät ist deaktiviert.',
  TANK_EMPTY: 'Der Wassertank ist leer. Bitte zuerst auffüllen.',
  IRRIGATION_LIMIT_EXCEEDED: 'Die Menge überschreitet eine Sicherheitsgrenze oder das Tageslimit.',
  COOLDOWN_ACTIVE: 'Die Bewässerungspause ist noch aktiv.',
  MQTT_PUBLISH_FAILED: 'Der Command konnte nicht an den Node gesendet werden.',
  API_UNAVAILABLE: 'Der Growboss-Controller ist derzeit nicht erreichbar.',
  TANK_STATUS_UNKNOWN: 'Es fehlt ein aktueller Tank-Messwert. Bitte Sensor und Verbindung prüfen.',
  COMMAND_PENDING: 'Ein Command wartet bereits auf die Bestätigung des Nodes.',
  NODE_NOT_ASSIGNED: 'Dieser Pflanze wurde noch kein Node zugewiesen.',
  NODE_NOT_FOUND: 'Der zugewiesene Node wurde nicht gefunden.',
  PLANT_NOT_FOUND: 'Diese Pflanze wurde nicht gefunden.',
  PROFILE_IN_USE:
    'Das Profil wird noch von einer Pflanze verwendet. Bitte zuerst ein anderes Profil zuweisen.',
  PROFILE_PROTECTED: 'Das Standardprofil kann nicht gelöscht werden.',
  PROFILE_EXISTS: 'Dieser Profilschlüssel ist bereits vergeben.',
  PROFILE_NOT_FOUND: 'Das ausgewählte Pflanzenprofil ist nicht verfügbar.',
  RULE_DISABLED: 'Diese Automation ist deaktiviert.',
  RULE_NOT_FOUND: 'Diese Automation wurde nicht gefunden.',
  VALIDATION_ERROR: 'Die Eingaben sind ungültig. Bitte Werte und Format prüfen.',
  CONFLICT: 'Der Eintrag existiert bereits oder der Node ist einer anderen Pflanze zugewiesen.',
  RESOURCE_IN_USE: 'Der Eintrag wird noch verwendet und kann nicht gelöscht werden.',
  NOT_FOUND: 'Der angeforderte Eintrag wurde nicht gefunden.',
  INTERNAL_ERROR: 'Im Controller ist ein Fehler aufgetreten. Bitte erneut versuchen.',
  HTTP_429: 'Zu viele Anfragen. Bitte kurz warten und erneut versuchen.',
  FIRMWARE_BUILDER_UNAVAILABLE: 'Firmware-Erstellung ist auf diesem Server nicht verfügbar.',
  HOTSPOT_UNAVAILABLE: 'Raspberry-Pi-Hotspot ist auf diesem Server nicht verfügbar.',
  FIRMWARE_BUILD_NOT_FOUND: 'Diese Firmware-Erstellung wurde nicht gefunden.',
  MQTT_HOST_REQUIRED: 'Bitte die im WLAN erreichbare MQTT-IP oder den Hostnamen eingeben.',
  NODE_ASSIGNED: 'Dieser Node ist einer Pflanze zugeordnet. Bitte die Zuordnung vorher aufheben.',
  NODE_NOT_MANAGED: 'Dieser Node wird nicht über den Einrichtungsassistenten verwaltet.',
  FIRMWARE_BUILD_PENDING:
    'Für diesen Node wird noch Firmware erstellt. Bitte den Abschluss abwarten.',
  NODE_CREDENTIALS_UNAVAILABLE:
    'Der private MQTT-Zugang konnte nicht sicher verwaltet werden. Bitte die Serverkonfiguration prüfen.',
};

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...init?.headers },
    });
  } catch {
    throw new ApiError('API_UNAVAILABLE', translations.API_UNAVAILABLE, 0);
  }
  if (!response.ok) {
    const body: { error?: { code?: string; message?: string } } = await response
      .json()
      .catch(() => ({}));
    const code = body.error?.code ?? 'REQUEST_FAILED';
    throw new ApiError(
      code,
      translations[code] ?? body.error?.message ?? 'Die Anfrage ist fehlgeschlagen.',
      response.status,
    );
  }
  if (response.status === 204) return undefined as T;
  const body: unknown = await response.json();
  const resource = path.split('?')[0];
  const schema =
    resource === '/container-status'
      ? containerMonitorSchema
      : resource === '/health'
        ? healthSchema
        : resource === '/onboarding' || resource === '/onboarding/complete'
          ? onboardingStateSchema
          : resource === '/node-setup'
            ? nodeSetupSchema
            : resource === '/hotspot'
              ? hotspotStatusSchema
              : resource === '/nodes/provision' || /^\/nodes\/[^/]+\/firmware$/.test(resource)
                ? provisionNodeResponseSchema
                : /^\/firmware-builds\/[^/]+$/.test(resource)
                  ? firmwareBuildSchema
                  : /^\/nodes\/[^/]+$/.test(resource)
                    ? nodeSchema
                    : resource === '/settings'
                      ? settingsSchema
                      : resource === '/plants'
                        ? init?.method === 'POST'
                          ? plantSchema
                          : plantSchema.array()
                        : resource === '/nodes'
                          ? nodeSchema.array()
                          : /^\/plants\/[^/]+$/.test(resource)
                            ? plantSchema
                            : resource.endsWith('/readings')
                              ? sensorReadingSchema.array()
                              : resource.endsWith('/irrigation-events')
                                ? irrigationEventSchema.array()
                                : resource.endsWith('/irrigate')
                                  ? irrigationEventSchema
                                  : resource.endsWith('/light-schedule')
                                    ? lightScheduleResponseSchema.nullable()
                                    : resource.endsWith('/automation-rules')
                                      ? init?.method === 'POST'
                                        ? automationRuleSchema
                                        : automationRuleSchema.array()
                                      : resource.startsWith('/automation-rules/')
                                        ? automationRuleSchema
                                        : resource.startsWith('/devices/')
                                          ? deviceSchema
                                          : null;
  if (schema) {
    const parsed = schema.safeParse(body);
    if (!parsed.success)
      throw new ApiError(
        'INVALID_API_RESPONSE',
        'Der Controller hat unerwartete Daten geliefert. Bitte API-Version prüfen.',
        response.status,
      );
    return parsed.data as T;
  }
  return body as T;
}

export const json = (value: unknown) => JSON.stringify(value);
export const dateTime = (date?: string | null) =>
  date
    ? new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' }).format(
        new Date(date),
      )
    : 'Noch nicht gemeldet';
import {
  containerMonitorSchema,
  automationRuleSchema,
  deviceSchema,
  firmwareBuildSchema,
  healthSchema,
  hotspotStatusSchema,
  irrigationEventSchema,
  lightScheduleResponseSchema,
  nodeSchema,
  nodeSetupSchema,
  onboardingStateSchema,
  plantSchema,
  provisionNodeResponseSchema,
  sensorReadingSchema,
  settingsSchema,
} from '@growboss/contracts';
