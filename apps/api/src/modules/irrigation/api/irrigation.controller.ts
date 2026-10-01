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
} from '@nestjs/common';
import { IrrigationService } from '../application/irrigation.service';
import { AutomationService } from '../application/automation.service';
import { ApiEndpoint, ApiErrors, ApiInput, ApiResourceId, apiTags } from '../../../common/openapi';
import { arrayOf, reference } from '../../../common/openapi-schemas';

const plantId = 'UUID der Pflanze aus GET /plants.';
const ruleExample = {
  module: 'irrigation',
  name: 'Bei trockener Erde bewässern',
  enabled: true,
  condition: { measurement: 'soil_moisture', operator: 'lt', threshold: 40 },
  action: { type: 'irrigation.dispense', amountMl: 150 },
  cooldownSeconds: 10800,
};
@Controller()
export class IrrigationController {
  constructor(
    @Inject(IrrigationService) private readonly irrigation: IrrigationService,
    @Inject(AutomationService) private readonly automation: AutomationService,
  ) {}

  @Post('plants/:id/irrigate')
  @HttpCode(202)
  @ApiEndpoint(
    'Begrenzte Bewässerung anfordern',
    'Reserviert eine manuelle Bewässerung und sendet einen nicht-retainierten MQTT-Command irrigation.dispense mit eindeutiger commandId, amountMl und begrenzter maxDurationSeconds. Vorher werden Pflanzenzuweisung, ONLINE-Kontakt, Pumpenfähigkeit, vorhandener/aktivierter Pumpenaktor, frischer Tankwert oberhalb der Leergrenze, Zyklusgrenze, nodeweite Bewässerungspause und rollierendes 24-Stunden-Limit geprüft. Gleichzeitige Anforderungen werden pro Node serialisiert. Offene sowie ungewisse fehlgeschlagene/abgelaufene Vorgänge zählen konservativ zum Budget. 202 bestätigt die Annahme; eine schnelle Node-Antwort kann bereits einen terminalen Status liefern. Den endgültigen Zustand über GET /plants/:id/irrigation-events oder /events verfolgen. Bei Brokerfehlern kann die Zustellung ungewiss sein; ein angelegter Fehlerdatensatz bleibt erhalten. Kein automatischer erneuter Versand nach Verbindungsverlust; der ESP32 bleibt die letzte lokale Sicherheitsinstanz.',
    apiTags.irrigation,
    reference('IrrigationEvent'),
    202,
  )
  @ApiResourceId(plantId)
  @ApiInput(
    'IrrigationRequest',
    'Positive ganze Wassermenge in ml. Die Profilgrenze kann unter dem Schema-Maximum von 1000 ml liegen; das Tomatenprofil erlaubt standardmäßig 250 ml je Vorgang.',
    { amountMl: 150 },
  )
  @ApiErrors({
    400: ['VALIDATION_ERROR'],
    404: ['PLANT_NOT_FOUND'],
    409: [
      'NODE_NOT_ASSIGNED',
      'NODE_OFFLINE',
      'DEVICE_NOT_FOUND',
      'DEVICE_DISABLED',
      'TANK_STATUS_UNKNOWN',
      'TANK_EMPTY',
      'IRRIGATION_LIMIT_EXCEEDED',
      'COMMAND_PENDING',
      'COOLDOWN_ACTIVE',
    ],
    413: ['PAYLOAD_TOO_LARGE'],
    503: ['MQTT_PUBLISH_FAILED'],
  })
  irrigate(@Param('id', ParseUUIDPipe) id: string, @Body() input: unknown) {
    return this.irrigation.irrigate(id, input);
  }

  @Get('plants/:id/automation-rules')
  @ApiEndpoint(
    'Automationsregeln auflisten',
    'Liefert die Regeln der Pflanze nach Anlagezeit aufsteigend, einschließlich deaktivierter Regeln. V1 wertet ausschließlich irrigation-Regeln für soil_moisture < threshold aus. Die Regel wird durch neue akzeptierte, frische MQTT-Telemetrie eines aktivierten Sensors geprüft, nicht durch diesen Abruf.',
    apiTags.automation,
    arrayOf('AutomationRule'),
  )
  @ApiResourceId(plantId)
  @ApiErrors({ 400: ['VALIDATION_ERROR'], 404: ['PLANT_NOT_FOUND'] })
  rules(@Param('id', ParseUUIDPipe) id: string) {
    return this.automation.listRules(id);
  }

  @Post('plants/:id/automation-rules')
  @ApiEndpoint(
    'Bewässerungsregel anlegen',
    'Legt eine validierte Bodenfeuchteregel an; der Aufruf selbst löst keine Bewässerung aus. action.amountMl darf die Zyklusgrenze des Pflanzenprofils nicht überschreiten. Die Ausführung benötigt zusätzlich den Regel-Cooldown und alle üblichen Irrigation-Sicherheitsprüfungen. Auslösungen, geplante Aktionen und Ergebnisse werden auditiert. Auch eine blockierte Ausführung kann lastTriggeredAt setzen, um wiederholte Fehlerereignisse zu drosseln.',
    apiTags.automation,
    reference('AutomationRule'),
    201,
  )
  @ApiResourceId(plantId)
  @ApiInput(
    'AutomationRuleInput',
    'module, name, condition, action und cooldownSeconds sind erforderlich. enabled wird ohne Angabe auf true gesetzt. condition und action sind vollständige, strikt validierte Objekte.',
    ruleExample,
  )
  @ApiErrors({
    400: ['VALIDATION_ERROR', 'IRRIGATION_LIMIT_EXCEEDED'],
    404: ['PLANT_NOT_FOUND'],
    413: ['PAYLOAD_TOO_LARGE'],
  })
  createRule(@Param('id', ParseUUIDPipe) id: string, @Body() input: unknown) {
    return this.automation.createRule(id, input);
  }

  @Patch('automation-rules/:id')
  @ApiEndpoint(
    'Automationsregel ändern oder pausieren',
    'Ersetzt ausschließlich übergebene Felder einer vorhandenen Regel. Werden condition oder action angegeben, müssen diese verschachtelten Objekte vollständig sein; es gibt keine Teiländerung einzelner Unterfelder. Die zusammengeführte Regel und die profilbasierte Zyklusgrenze werden erneut validiert. Der Aufruf führt die Regel nicht aus.',
    apiTags.automation,
    reference('AutomationRule'),
  )
  @ApiResourceId('UUID der Automationsregel aus GET /plants/:id/automation-rules.')
  @ApiInput(
    'AutomationRulePatch',
    'Teiländerung auf der obersten Ebene. Beispiel: Regel pausieren; ein leeres Objekt ist ebenfalls zulässig.',
    { enabled: false },
  )
  @ApiErrors({
    400: ['VALIDATION_ERROR', 'IRRIGATION_LIMIT_EXCEEDED'],
    404: ['RULE_NOT_FOUND', 'NOT_FOUND'],
    413: ['PAYLOAD_TOO_LARGE'],
  })
  updateRule(@Param('id', ParseUUIDPipe) id: string, @Body() input: unknown) {
    return this.automation.updateRule(id, input);
  }

  @Delete('automation-rules/:id')
  @HttpCode(204)
  @ApiEndpoint(
    'Automationsregel löschen',
    'Entfernt die Regel. Bereits angeforderte Bewässerungen werden dadurch nicht abgebrochen; ihre Ereignisse und Auditeinträge bleiben erhalten. Regeln archivierter Pflanzen sind hier nicht löschbar.',
    apiTags.automation,
    undefined,
    204,
  )
  @ApiResourceId('UUID der zu löschenden Automationsregel.')
  @ApiErrors({ 400: ['VALIDATION_ERROR'], 404: ['RULE_NOT_FOUND', 'NOT_FOUND'] })
  async deleteRule(@Param('id', ParseUUIDPipe) id: string) {
    await this.automation.deleteRule(id);
  }
}
