import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Res,
} from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { defaultNodeHardware } from '@growboss/contracts';
import type { Response } from 'express';
import { ApiEndpoint, ApiErrors, ApiInput, ApiResourceId, apiTags } from '../../common/openapi';
import { reference } from '../../common/openapi-schemas';
import { ProvisioningService } from './provisioning.service';

const requestExample = {
  requestId: '4f732137-dda8-4c33-99af-a412cf553001',
  displayName: 'Grow-Einheit 02',
  board: 'esp32',
  network: {
    mode: 'wifi',
    ssid: 'Mein-WLAN',
    password: 'beispiel123',
    mqttHost: '192.168.1.10',
    mqttPort: 1883,
  },
  hardware: defaultNodeHardware('esp32', true),
};
const inputErrors = { 400: ['VALIDATION_ERROR'], 413: ['PAYLOAD_TOO_LARGE'] };
@Controller()
export class ProvisioningController {
  constructor(@Inject(ProvisioningService) private readonly provisioning: ProvisioningService) {}

  @Delete('nodes/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiResourceId(
    'UUID eines durch diese Installation provisionierten Nodes. Bereits entfernte UUIDs sind idempotent; unbekannte UUIDs ergeben404.',
  )
  @ApiEndpoint(
    'Node entfernen und Zugang widerrufen',
    'Archiviert einen verwalteten Node und entzieht seine private MQTT-Zugangsdaten atomar. Zuvor die aktive Pflanzenzuweisung lösen und alle Bewässerungs-, Licht- und Firmware-Buildvorgänge abschließen. Unverwaltete Legacy-/Simulator-Nodes werden nicht übernommen und liefern409. Historische Messwerte, Bewässerungen, Auditdaten und Buildmetadaten bleiben erhalten. UUID und nodeKey bleiben dauerhaft als Archivmarker reserviert; spätere Statusmeldungen und Zeit-Leaseerneuerungen werden ignoriert. Node-, Build-, Download- und Rebuildzugriffe ergeben danach404. Das Gerät wird nicht geflasht; die Firmware beendet Aktoren spätestens beim Ablauf ihrer Offline-Lease. Wiederholtes DELETE auf einen archivierten Node liefert204 und kann private Artefaktbereinigung erneut versuchen. Interne Builderarchive werden best effort gelöscht; bei Nichterreichbarkeit bleiben sie ausschließlich im privaten Buildervolume. Fehler beim Credentialentzug verhindern die Archivierung bzw. lösen Dateiwiederherstellung aus und liefern503.',
    apiTags.nodes,
    undefined,
    204,
  )
  @ApiErrors({
    400: ['VALIDATION_ERROR'],
    404: ['NODE_NOT_FOUND'],
    409: ['NODE_ASSIGNED', 'COMMAND_PENDING', 'FIRMWARE_BUILD_PENDING', 'NODE_NOT_MANAGED'],
    503: ['NODE_CREDENTIALS_UNAVAILABLE'],
  })
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.provisioning.deleteNode(id);
  }
  @Get('node-setup')
  @Header('Cache-Control', 'no-store')
  @ApiEndpoint(
    'Node-Einrichtung vorbereiten',
    'Liefert unterstützte ESP32-Boards, die aktuelle Erreichbarkeit des internen Firmware-Builders, den optionalen Raspberry-Pi-Hotspotstatus und einen MQTT-Hostvorschlag. Der vorgeschlagene Host muss vom ESP32 erreichbar sein; Docker-Dienstnamen und localhost sind dafür ungeeignet. Dieser Abruf verändert keine Konfiguration und enthält keine Zugangsdaten.',
    apiTags.provisioning,
    reference('NodeSetup'),
  )
  @ApiErrors()
  setup() {
    return this.provisioning.setup();
  }

  @Post('nodes/provision')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  @ApiEndpoint(
    'Node anlegen und Firmware erstellen',
    'Reserviert einen neuen Node mit zufälligem MQTT-Schlüssel und Status UNKNOWN sowie einen individuellen Firmware-Build. requestId ist installationsweit eindeutig: Wiederholungen liefern denselben Node/Build und starten keinen weiteren Auftrag. Der Node wird erst nach echtem Statuskontakt online. Für wifi ist ssid erforderlich; password darf bei offenem WLAN fehlen. Bei hotspot werden private Zugangsdaten vom Pi-Dienst gelesen. WLAN-Passwörter werden nicht in PostgreSQL gespeichert; MQTT-Passwörter liegen in einer privaten Datei und werden nicht ausgegeben. Die Hardware-Konfiguration wird als letzte angeforderte Konfiguration gespeichert; sie bestätigt keinen Flashvorgang. Ohne hardware sind alle Geräte deaktiviert. Neu entdeckte Aktoren brauchen zusätzlich die Freigabe über PATCH /devices/{id}. HTTP 202 kann bereits einen FAILED-Build enthalten; Buildstatus nachladen und bei Fehler eine neue requestId verwenden.',
    apiTags.provisioning,
    reference('ProvisionNodeResponse'),
    202,
  )
  @ApiInput(
    'NodeProvisionRequest',
    'Individuelle Netzwerk- und Hardwarekonfiguration; GPIOs müssen für das Board zugelassen und aktivierte Pins eindeutig sein.',
    requestExample,
  )
  @ApiErrors({
    ...inputErrors,
    400: ['VALIDATION_ERROR', 'MQTT_HOST_REQUIRED', 'INVALID_MQTT_HOST'],
    409: ['REQUEST_ID_CONFLICT'],
    503: ['FIRMWARE_BUILDER_UNAVAILABLE', 'HOST_AGENT_UNAVAILABLE', 'HOTSPOT_UNAVAILABLE'],
  })
  provision(@Body() body: unknown) {
    return this.provisioning.provision(body);
  }

  @Patch('nodes/:id')
  @Header('Cache-Control', 'no-store')
  @ApiEndpoint(
    'Node-Anzeigenamen ändern',
    'Ändert ausschließlich den Anzeigenamen eines bestehenden Nodes. Die stabile MQTT-Kennung, Zugangsdaten und Hardware-Konfiguration bleiben erhalten. Spätere MQTT-Discovery überschreibt den Namen nicht. Der Aufruf startet keinen Firmware-Build und löst keine Aktorcommands aus.',
    apiTags.nodes,
    reference('Node'),
  )
  @ApiResourceId('UUID des bestehenden Nodes.')
  @ApiInput('NodePatch', 'Nichtleerer Anzeigename mit maximal 120 Zeichen.', {
    displayName: 'Tomaten im Gewächshaus',
  })
  @ApiErrors({ ...inputErrors, 404: ['NODE_NOT_FOUND'] })
  update(@Param('id', new ParseUUIDPipe()) id: string, @Body() body: unknown) {
    return this.provisioning.updateNode(id, body);
  }

  @Post('nodes/:id/firmware')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  @ApiEndpoint(
    'Firmware für bestehenden Node erstellen',
    'Erstellt mit derselben Request-Struktur wie POST /nodes/provision eine neue Firmware für einen vorhandenen, verwalteten Node. nodeKey und private MQTT-Zugangsdaten werden beibehalten. Ein Node ohne nutzbare private Credentialdatei kann hier nicht übernommen werden; einen neuen Node provisionieren. Anzeigename, Board und öffentliche Hardware-Konfiguration werden als letzte Anforderung gespeichert. Netzwerkpasswörter gehen ausschließlich an den internen Builder. Eine neue requestId startet einen neuen Build; dieselbe requestId liefert den ursprünglichen Auftrag. Das alte Gerät wird nicht automatisch geflasht oder neu gestartet. Abgebrochene Dispatches erhalten FAILED und werden nicht automatisch erneut gesendet.',
    apiTags.provisioning,
    reference('ProvisionNodeResponse'),
    202,
  )
  @ApiResourceId('UUID eines mit privaten MQTT-Zugangsdaten verwalteten Nodes.')
  @ApiInput(
    'NodeProvisionRequest',
    'Vollständige neue Firmwarekonfiguration einschließlich Anzeigename und eindeutiger requestId.',
    requestExample,
  )
  @ApiErrors({
    ...inputErrors,
    400: ['VALIDATION_ERROR', 'MQTT_HOST_REQUIRED', 'INVALID_MQTT_HOST'],
    404: ['NODE_NOT_FOUND'],
    409: ['NODE_NOT_MANAGED', 'REQUEST_ID_CONFLICT'],
    503: ['FIRMWARE_BUILDER_UNAVAILABLE', 'HOST_AGENT_UNAVAILABLE', 'HOTSPOT_UNAVAILABLE'],
  })
  rebuild(@Param('id', new ParseUUIDPipe()) id: string, @Body() body: unknown) {
    return this.provisioning.provision(body, id);
  }

  @Get('firmware-builds/:id')
  @Header('Cache-Control', 'no-store')
  @ApiEndpoint(
    'Firmware-Buildstatus abrufen',
    'Liefert ausschließlich die öffentliche Buildprojektion. Bei laufenden Builds wird der interne Builder abgefragt. READY liefert eine lokale downloadUrl; FAILED enthält einen allgemeinen Fehler ohne Buildlogs oder Zugangsdaten. Bekannte Builds werden nach API-Neustart weiter geprüft; unterbrochene Dispatches werden FAILED. Ein dauerhaft nicht abgeschlossener Build wird nach 30 Minuten beendet. finishedAt ist für READY/FAILED gesetzt. Downloads und Statusantworten werden nicht zwischengespeichert.',
    apiTags.provisioning,
    reference('FirmwareBuild'),
  )
  @ApiResourceId('UUID des Firmware-Builds, nicht des Nodes oder der requestId.')
  @ApiErrors({ 400: ['VALIDATION_ERROR'], 404: ['FIRMWARE_BUILD_NOT_FOUND'] })
  build(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.provisioning.getBuild(id);
  }

  @Get('firmware-builds/:id/download')
  @Header('Cache-Control', 'private, no-store')
  @ApiEndpoint(
    'Individuelle Firmware herunterladen',
    'Liefert das ZIP-Archiv eines READY-Builds über den authentifizierten internen Builder. Das Archiv enthält die individuelle Firmware und Flashinformationen; darin sind Netzwerkzugangsdaten eingebettet. Privat behandeln und nicht öffentlich teilen. Die API liefert keine Passwortprojektion und erlaubt kein Caching. Ein Download flasht keine Hardware. Das Archiv ist auf 32 MiB begrenzt; bei fehlendem oder noch nicht fertigem Build gelten 404 bzw. 409.',
    apiTags.provisioning,
  )
  @ApiResourceId('UUID des fertigen Firmware-Builds.')
  @ApiResponse({
    status: 200,
    description: 'Individuelles ZIP-Archiv als Datei; enthält private Firmwarezugangsdaten.',
    content: { 'application/zip': { schema: { type: 'string', format: 'binary' } } },
    headers: { 'Cache-Control': { schema: { type: 'string' }, description: 'private, no-store' } },
  })
  @ApiErrors({
    400: ['VALIDATION_ERROR'],
    404: ['FIRMWARE_BUILD_NOT_FOUND'],
    409: ['FIRMWARE_BUILD_NOT_READY'],
    503: ['FIRMWARE_DOWNLOAD_UNAVAILABLE', 'FIRMWARE_BUILDER_UNAVAILABLE'],
  })
  async download(@Param('id', new ParseUUIDPipe()) id: string, @Res() response: Response) {
    const archive = await this.provisioning.download(id);
    response.setHeader('Content-Type', 'application/zip');
    response.setHeader('Content-Disposition', `attachment; filename="growboss-firmware-${id}.zip"`);
    response.send(archive);
  }

  @Get('hotspot')
  @Header('Cache-Control', 'no-store')
  @ApiEndpoint(
    'Raspberry-Pi-Hotspotstatus abrufen',
    'Liefert Verfügbarkeit, Aktivität, SSID und lokale Adresse des optionalen Pi-Hotspots. WLAN-Passwort und Host-Diensttoken sind nicht enthalten. Ohne verbundenen Host-Dienst, etwa auf macOS, ist available false und message erläutert die fehlende Unterstützung. Der Abruf schaltet kein Netzwerk um.',
    apiTags.hotspot,
    reference('HotspotStatus'),
  )
  @ApiErrors()
  hotspot() {
    return this.provisioning.getHotspot();
  }

  @Post('hotspot')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiEndpoint(
    'Raspberry-Pi-Hotspot konfigurieren',
    'Konfiguriert über den optionalen lokalen Host-Dienst die SSID und das WPA-Passwort des Raspberry-Pi-Hotspots. Dies kann die Netzwerkverbindung des Pi ändern. Die Antwort enthält nur den öffentlichen Status, niemals das Passwort. Ohne unterstützten und verbundenen Pi-Dienst wird 503 zurückgegeben; dieser Endpunkt emuliert auf macOS keinen Hotspot. Zugangsdaten werden privat durch den Host-Dienst verwaltet.',
    apiTags.hotspot,
    reference('HotspotStatus'),
  )
  @ApiInput(
    'HotspotConfiguration',
    'SSID mit 1–32 UTF-8-Bytes und WPA-Passwort mit 8–63 druckbaren ASCII-Zeichen.',
    { ssid: 'Growboss', password: 'beispiel123' },
  )
  @ApiErrors({ ...inputErrors, 503: ['HOST_AGENT_UNAVAILABLE', 'HOTSPOT_UNAVAILABLE'] })
  configure(@Body() body: unknown) {
    return this.provisioning.configureHotspot(body);
  }
}
