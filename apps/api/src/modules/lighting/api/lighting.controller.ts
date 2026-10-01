import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { LightingService } from '../application/lighting.service';
import { ApiEndpoint, ApiErrors, ApiInput, ApiResourceId, apiTags } from '../../../common/openapi';
import { nullableReference, reference } from '../../../common/openapi-schemas';

@Controller('plants/:id')
export class LightingController {
  constructor(@Inject(LightingService) private readonly lighting: LightingService) {}

  @Get('light-schedule')
  @ApiEndpoint(
    'Lichtplan abrufen',
    'Liefert den gespeicherten Lichtplan der Pflanze oder null, wenn noch kein Plan existiert. Ein vorhandener Plan ist keine Ausführungsbestätigung; den bestätigten Lichtzustand enthält lightState in den Pflanzendetails.',
    apiTags.lighting,
    nullableReference('LightSchedule'),
  )
  @ApiResourceId('UUID der Pflanze.')
  @ApiErrors({ 400: ['VALIDATION_ERROR'], 404: ['PLANT_NOT_FOUND'] })
  getSchedule(@Param('id', ParseUUIDPipe) id: string) {
    return this.lighting.getSchedule(id);
  }

  @Put('light-schedule')
  @ApiEndpoint(
    'Lichtplan vollständig speichern',
    'Legt den Plan an oder ersetzt alle Planfelder. startTime ist inklusive, endTime exklusiv; gleiche Uhrzeiten sind unzulässig. Zeiträume über Mitternacht sowie Sommer-/Winterzeit werden über die IANA-Zeitzone berücksichtigt. Die Planung wird etwa alle zehn Sekunden geprüft. Der Plan wird auch bei Offline-Node oder unterbrochenem MQTT gespeichert; 200 bestätigt die Speicherung, nicht das Schalten. enabled: false deaktiviert die Planung und schaltet einen bereits laufenden Lichtaktor nicht aus. Ein aktivierter Plan kann manuelle Schaltzustände beim nächsten Planungslauf wieder überschreiben.',
    apiTags.lighting,
    reference('LightSchedule'),
  )
  @ApiResourceId('UUID der Pflanze.')
  @ApiInput(
    'LightScheduleInput',
    'Alle fünf Felder sind erforderlich. Uhrzeiten werden in der angegebenen Zeitzone interpretiert.',
    {
      enabled: true,
      startTime: '06:00',
      endTime: '22:00',
      brightnessPercent: 80,
      timezone: 'Europe/Berlin',
    },
  )
  @ApiErrors({ 400: ['VALIDATION_ERROR'], 404: ['PLANT_NOT_FOUND'], 413: ['PAYLOAD_TOO_LARGE'] })
  saveSchedule(@Param('id', ParseUUIDPipe) id: string, @Body() input: unknown) {
    return this.lighting.saveSchedule(id, input);
  }

  @Put('light')
  @HttpCode(202)
  @ApiEndpoint(
    'Licht manuell schalten oder dimmen',
    'Sendet lighting.set mit einem booleschen Schaltzustand und einer begrenzten Helligkeit von 0–100 %. Erfordert einen frisch ONLINE gemeldeten Node, lighting.light-Fähigkeit und einen vorhandenen aktivierten Lichtaktor. Bei on: false wird brightnessPercent auf 0 normalisiert. Der zurückgegebene LightState enthält zunächst den gewünschten Zustand; nur ein gesetztes confirmedAt belegt die Node-Bestätigung. Offline/Reboot entwertet frühere Bestätigungen. Ein aktiver Zeitplan kann die manuelle Änderung etwa beim nächsten Zehn-Sekunden-Lauf überschreiben.',
    apiTags.lighting,
    nullableReference('LightState'),
    202,
  )
  @ApiResourceId('UUID der Pflanze.')
  @ApiInput(
    'LightRequest',
    'on und brightnessPercent sind erforderlich. Auch beim Ausschalten brightnessPercent mitsenden; der Controller setzt den Wert dann auf 0.',
    { on: true, brightnessPercent: 75 },
  )
  @ApiErrors({
    400: ['VALIDATION_ERROR'],
    404: ['PLANT_NOT_FOUND'],
    409: ['NODE_OFFLINE', 'DEVICE_NOT_FOUND', 'DEVICE_DISABLED'],
    413: ['PAYLOAD_TOO_LARGE'],
    503: ['MQTT_PUBLISH_FAILED'],
  })
  setLight(@Param('id', ParseUUIDPipe) id: string, @Body() input: unknown) {
    return this.lighting.setLight(id, input);
  }
}
