import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiParam, ApiQuery } from '@nestjs/swagger';
import { CoreService } from '../application/core.service';
import { ApiEndpoint, ApiErrors, ApiInput, ApiResourceId, apiTags } from '../../../common/openapi';
import { arrayOf, measurementValues, reference } from '../../../common/openapi-schemas';

const plantId =
  'UUID der Pflanze. Archivierte Pflanzen sind über diese REST-Schnittstelle nicht mehr abrufbar.';
const inputErrors = { 400: ['VALIDATION_ERROR'], 413: ['PAYLOAD_TOO_LARGE'] };
@Controller()
export class CoreController {
  constructor(@Inject(CoreService) private readonly core: CoreService) {}

  @Get('plants')
  @ApiEndpoint(
    'Pflanzen auflisten',
    'Liefert bis zu 200 nicht archivierte Pflanzen, nach Anlagezeit aufsteigend. Jede Pflanze enthält den zugewiesenen Node, die letzten bekannten Werte aktivierter Sensoren, die letzte Bewässerung und den angeforderten/bestätigten Lichtzustand. Alte Messwerte werden nicht ausgeblendet; timestamp prüfen. Die Liste ist aktuell nicht paginiert.',
    apiTags.plants,
    arrayOf('Plant'),
  )
  @ApiErrors()
  listPlants() {
    return this.core.listPlants();
  }

  @Post('plants')
  @ApiEndpoint(
    'Pflanze anlegen',
    'Legt eine Pflanze mit einem vorhandenen Profil an. nodeId ist optional oder null. Ein Node kann höchstens einer sichtbaren Pflanze zugeordnet sein; seine UUID erhält man aus GET /nodes. Liefert die angereicherte Pflanzendarstellung. Beim Anlegen werden keine Geräte geschaltet und keine Bewässerung ausgelöst.',
    apiTags.plants,
    reference('Plant'),
    201,
  )
  @ApiInput(
    'PlantInput',
    'name und species sind erforderlich; profileKey wird ohne Angabe auf tomato gesetzt. Unbekannte Felder werden abgelehnt.',
    { name: 'Tomate #1', species: 'Solanum lycopersicum', profileKey: 'tomato', nodeId: null },
  )
  @ApiErrors({
    ...inputErrors,
    400: ['VALIDATION_ERROR', 'PROFILE_NOT_FOUND'],
    404: ['NODE_NOT_FOUND'],
    409: ['CONFLICT'],
  })
  createPlant(@Body() input: unknown) {
    return this.core.createPlant(input);
  }

  @Get('plants/:id')
  @ApiEndpoint(
    'Pflanzendetails abrufen',
    'Liefert die Pflanze mit Node und Geräten, latestReadings, lastIrrigation und lightState. Ohne Node sind node/lightState null und latestReadings leer. latestReadings enthält je Messgröße den letzten bekannten Wert; ein ONLINE-Node garantiert keinen frischen Sensorwert.',
    apiTags.plants,
    reference('Plant'),
  )
  @ApiResourceId(plantId)
  @ApiErrors({ 400: ['VALIDATION_ERROR'], 404: ['PLANT_NOT_FOUND'] })
  getPlant(@Param('id', ParseUUIDPipe) id: string) {
    return this.core.getPlant(id);
  }

  @Patch('plants/:id')
  @ApiEndpoint(
    'Pflanze ändern',
    'Ändert ausschließlich übergebene Felder. nodeId: null löst die Zuweisung. Profil und Ziel-Node müssen vorhanden sein; ein bereits zugewiesener Node verursacht einen Konflikt. Während einer offenen Bewässerung sind Änderungen gesperrt. Liefert die aktualisierte angereicherte Darstellung.',
    apiTags.plants,
    reference('Plant'),
  )
  @ApiResourceId(plantId)
  @ApiInput(
    'PlantPatch',
    'Teiländerung; auch ein leeres Objekt ist zulässig. Der Profilschlüssel muss in GET /settings vorhanden sein.',
    { name: 'Tomate am Fenster', nodeId: null },
  )
  @ApiErrors({
    ...inputErrors,
    400: ['VALIDATION_ERROR', 'PROFILE_NOT_FOUND'],
    404: ['PLANT_NOT_FOUND', 'NODE_NOT_FOUND', 'NOT_FOUND'],
    409: ['COMMAND_PENDING', 'CONFLICT'],
  })
  updatePlant(@Param('id', ParseUUIDPipe) id: string, @Body() input: unknown) {
    return this.core.updatePlant(id, input);
  }

  @Delete('plants/:id')
  @HttpCode(204)
  @ApiEndpoint(
    'Pflanze archivieren',
    'Archiviert die Pflanze, entfernt ihre Node-Zuweisung und deaktiviert ihre Automationen und Lichtplanung. Bewässerungs- und Audithistorie bleiben in der Datenbank erhalten, sind über die archivierte Pflanzen-ID aber nicht mehr abrufbar. Offene Bewässerungen verhindern die Archivierung. Die Archivierung schaltet einen bereits laufenden Lichtaktor nicht physisch aus. Eine Wiederherstellung ist in V1 nicht über REST vorgesehen.',
    apiTags.plants,
    undefined,
    204,
  )
  @ApiResourceId(plantId)
  @ApiErrors({
    400: ['VALIDATION_ERROR'],
    404: ['PLANT_NOT_FOUND', 'NOT_FOUND'],
    409: ['COMMAND_PENDING', 'CONFLICT'],
  })
  async deletePlant(@Param('id', ParseUUIDPipe) id: string) {
    await this.core.deletePlant(id);
  }

  @Get('nodes')
  @ApiEndpoint(
    'Nodes auflisten',
    'Liefert bis zu 200 per MQTT entdeckte oder angelegte Nodes, nach nodeKey sortiert, mit Geräten und optionaler Pflanzenzuweisung. ONLINE wird anhand der letzten lebenden Nachricht und der konfigurierten Kontaktfrist ermittelt. MQTT verwendet nodeKey; REST verwendet id als UUID. Neu entdeckte Aktoren müssen zunächst über PATCH /devices/:id freigegeben werden.',
    apiTags.nodes,
    arrayOf('Node'),
  )
  @ApiErrors()
  listNodes() {
    return this.core.listNodes();
  }

  @Get('nodes/:id')
  @ApiEndpoint(
    'Node-Details abrufen',
    'Liefert einen Node mit Geräten, vollständiger optionaler Pflanzenzuweisung und Lichtzustand. Die Zuweisung ist null, wenn keine Pflanze mit diesem Node verbunden ist. DEGRADED oder UNKNOWN berechtigt ebenso wie OFFLINE nicht zum Senden von Aktorcommands.',
    apiTags.nodes,
    reference('Node'),
  )
  @ApiResourceId(
    'UUID des Datenbank-Nodes aus GET /nodes. Nicht den MQTT-Schlüssel wie GB-01 einsetzen.',
  )
  @ApiErrors({ 400: ['VALIDATION_ERROR'], 404: ['NODE_NOT_FOUND'] })
  getNode(@Param('id', ParseUUIDPipe) id: string) {
    return this.core.getNode(id);
  }

  @Get('plants/:id/readings')
  @ApiEndpoint(
    'Messwerthistorie abrufen',
    'Liefert Messwerte des aktuell zugewiesenen Nodes in chronologisch aufsteigender Reihenfolge. Ohne from beginnt das Fenster 24 Stunden vor dem Abruf; ohne to gibt es keine zusätzliche obere Zeitgrenze. Bei mehr Treffern werden die jüngsten limit Datensätze des Fensters gewählt und anschließend aufsteigend sortiert. from und to sind inklusive; wenn beide explizit angegeben sind, darf from nicht nach to liegen. Zusätzliche Queryparameter werden abgelehnt. Ohne Node ist die Liste leer. Gespeicherte historische Daten deaktivierter Sensoren bleiben enthalten. Telemetrie kommt über growboss/nodes/{nodeKey}/telemetry und besitzt keinen REST-Schreibendpunkt.',
    apiTags.readings,
    arrayOf('SensorReading'),
  )
  @ApiResourceId(plantId)
  @ApiQuery({
    name: 'from',
    required: false,
    description:
      'Inklusive Fensteruntergrenze als ISO-8601-Zeit mit Zeitzonenoffset. Standard: Zeitpunkt des Abrufs minus 24 Stunden.',
    schema: { type: 'string', format: 'date-time' },
    example: '2026-10-01T00:00:00.000Z',
  })
  @ApiQuery({
    name: 'to',
    required: false,
    description: 'Optionale inklusive Fensterobergrenze als ISO-8601-Zeit mit Zeitzonenoffset.',
    schema: { type: 'string', format: 'date-time' },
    example: '2026-10-01T23:59:59.000Z',
  })
  @ApiQuery({
    name: 'measurement',
    required: false,
    description: 'Optional auf eine Messgröße einschränken.',
    enum: measurementValues,
    example: 'soil_moisture',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    description: 'Maximale Zahl der jüngsten Datensätze im gewählten Fenster.',
    schema: { type: 'integer', minimum: 1, maximum: 2000, default: 500 },
  })
  @ApiErrors({ 400: ['VALIDATION_ERROR'], 404: ['PLANT_NOT_FOUND'] })
  readings(@Param('id', ParseUUIDPipe) id: string, @Query() query: Record<string, unknown>) {
    return this.core.readings(id, query);
  }

  @Get('plants/:id/irrigation-events')
  @ApiEndpoint(
    'Bewässerungshistorie abrufen',
    'Liefert die letzten 100 Bewässerungsvorgänge der Pflanze, nach startedAt absteigend. requestedMl ist die Anforderung/Reservierung; actualMl enthält eine vom Node gemeldete Menge oder null. PENDING und SENT sind keine physische Bestätigung. FAILED und TIMED_OUT schließen eine bereits erfolgte Abgabe nicht aus und bleiben vorsorglich im nodeweiten Budget berücksichtigt.',
    apiTags.readings,
    arrayOf('IrrigationEvent'),
  )
  @ApiResourceId(plantId)
  @ApiErrors({ 400: ['VALIDATION_ERROR'], 404: ['PLANT_NOT_FOUND'] })
  irrigationEvents(@Param('id', ParseUUIDPipe) id: string) {
    return this.core.irrigationEvents(id);
  }

  @Get('plants/:id/audit-events')
  @ApiEndpoint(
    'Auditereignisse abrufen',
    'Liefert die letzten 100 Auditereignisse der Pflanze, zeitlich absteigend. Erfasst unter anderem Regelauslösung, Aktionsplanung, Commandversand, Bestätigung und Fehler. details enthält ereignisspezifische Informationen; event und module bleiben maschinenlesbare Kennungen.',
    apiTags.readings,
    arrayOf('AuditEvent'),
  )
  @ApiResourceId(plantId)
  @ApiErrors({ 400: ['VALIDATION_ERROR'], 404: ['PLANT_NOT_FOUND'] })
  auditEvents(@Param('id', ParseUUIDPipe) id: string) {
    return this.core.auditEvents(id);
  }

  @Get('settings')
  @ApiEndpoint(
    'Systemeinstellungen und Profile lesen',
    'Liefert Version, Umgebung, Brokerhostname, Sicherheitsgrenzen und vollständige Pflanzenprofile. Zugangsdaten werden nicht ausgegeben. Systemwerte werden per Environment konfiguriert; eigene Pflanzenprofile werden dauerhaft in der Datenbank gespeichert. Die zurückgegebenen Grenzen helfen beim Anzeigen von Frische und Sperren; verbindlich prüft der Controller jede Aktion erneut.',
    apiTags.settings,
    reference('Settings'),
  )
  @ApiErrors()
  settings() {
    return this.core.settings();
  }

  @Post('profiles')
  @ApiEndpoint(
    'Pflanzenprofil anlegen',
    'Speichert ein eigenes Pflanzenprofil dauerhaft. Der eindeutige Schlüssel darf kein vorhandenes Profil ersetzen. Bodenfeuchte, Wassermengen, Pausen und optionale Licht-/Temperaturwerte werden validiert. Das Anlegen schaltet keine Aktoren; das Profil ist anschließend bei Pflanzen auswählbar.',
    apiTags.settings,
    reference('PlantProfile'),
    201,
  )
  @ApiInput(
    'PlantProfile',
    'Vollständiges Profil; Feuchtemaximum muss mindestens dem Minimum entsprechen, Tageslimit mindestens der Menge pro Vorgang. Lichtbeginn und -ende müssen verschieden sein.',
    {
      key: 'basilikum',
      name: 'Basilikum',
      irrigation: {
        moisture: { targetMin: 45, targetMax: 70 },
        limits: { maxPerCycleMl: 100, minimumIntervalMinutes: 180, maxPerDayMl: 400 },
      },
    },
  )
  @ApiErrors({ 400: ['VALIDATION_ERROR'], 409: ['PROFILE_EXISTS'] })
  createProfile(@Body() input: unknown) {
    return this.core.createProfile(input);
  }

  @Put('profiles/:key')
  @ApiEndpoint(
    'Pflanzenprofil bearbeiten',
    'Ersetzt die Werte eines vorhandenen Profils dauerhaft, einschließlich Standardprofilen. Der Schlüssel bleibt unverändert. Neue Bewässerungsgrenzen gelten für künftige Vorgänge aller zugeordneten Pflanzen; vorhandene Lichtpläne bleiben unverändert. Das Speichern sendet keine Gerätebefehle. Archivierte oder unbekannte Profile sind nicht bearbeitbar.',
    apiTags.settings,
    reference('PlantProfile'),
  )
  @ApiParam({
    name: 'key',
    description: 'Unveränderlicher Profilschlüssel aus GET /settings.',
    schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' },
    example: 'tomato',
  })
  @ApiInput(
    'PlantProfileUpdate',
    'Vollständige Profilwerte ohne key und canDelete. Optionale Licht- und Temperaturmodule können entfallen.',
    {
      name: 'Tomate',
      irrigation: {
        moisture: { targetMin: 40, targetMax: 65 },
        limits: { maxPerCycleMl: 250, minimumIntervalMinutes: 180, maxPerDayMl: 1000 },
      },
    },
  )
  @ApiErrors({ 400: ['VALIDATION_ERROR'], 404: ['PROFILE_NOT_FOUND'] })
  updateProfile(@Param('key') key: string, @Body() input: unknown) {
    return this.core.updateProfile(key, input);
  }

  @Delete('profiles/:key')
  @HttpCode(204)
  @ApiEndpoint(
    'Pflanzenprofil löschen',
    'Archiviert ein eigenes Profil und entfernt es aus der Auswahl. Wiederholtes Löschen eines archivierten Profils liefert ebenfalls 204. Standardprofile und Profile, die noch einer aktiven Pflanze zugewiesen sind, bleiben geschützt (409). Der Schlüssel bleibt reserviert; gespeicherte Daten werden nicht gelöscht.',
    apiTags.settings,
    undefined,
    204,
  )
  @ApiParam({
    name: 'key',
    description: 'Profilschlüssel aus GET /settings, keine UUID.',
    schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' },
    example: 'basilikum',
  })
  @ApiErrors({
    400: ['VALIDATION_ERROR'],
    404: ['PROFILE_NOT_FOUND'],
    409: ['PROFILE_PROTECTED', 'PROFILE_IN_USE'],
  })
  deleteProfile(@Param('key') key: string) {
    return this.core.deleteProfile(key);
  }

  @Patch('devices/:id')
  @ApiEndpoint(
    'Gerät freigeben oder kalibrieren',
    'Ändert enabled, name und/oder calibrationMlPerSecond. Eine positive Kalibrierung wird in metadata gespeichert; bei Bewässerung wird die erforderliche Laufzeit mit Sicherheitsaufschlag aus Menge/Förderleistung berechnet und gegen die maximale Laufzeit geprüft. Die Änderung schaltet keinen Aktor direkt. Solange für denselben Node eine Bewässerung offen ist, sind Geräteänderungen gesperrt. Auch ein leeres Objekt ist zulässig.',
    apiTags.nodes,
    reference('Device'),
  )
  @ApiResourceId('UUID des Geräts aus node.devices. Nicht deviceKey wie pump-01 einsetzen.')
  @ApiInput(
    'DevicePatch',
    'Teiländerung des Geräts. calibrationMlPerSecond muss strikt größer als 0 und höchstens 1000 sein.',
    { enabled: true, calibrationMlPerSecond: 10 },
  )
  @ApiErrors({ ...inputErrors, 404: ['DEVICE_NOT_FOUND', 'NOT_FOUND'], 409: ['COMMAND_PENDING'] })
  updateDevice(@Param('id', ParseUUIDPipe) id: string, @Body() input: unknown) {
    return this.core.updateDevice(id, input);
  }
}
