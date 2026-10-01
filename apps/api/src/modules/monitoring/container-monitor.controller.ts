import { Controller, Get, Header, Inject } from '@nestjs/common';
import { ApiEndpoint, ApiErrors, apiTags } from '../../common/openapi';
import { reference } from '../../common/openapi-schemas';
import { ContainerMonitorService } from './container-monitor.service';

@Controller()
export class ContainerMonitorController {
  constructor(@Inject(ContainerMonitorService) private readonly monitor: ContainerMonitorService) {}

  @Get('container-status')
  @Header('Cache-Control', 'no-store')
  @ApiEndpoint(
    'Docker-Container und Laufzeiten abfragen',
    'Liefert ausschließlich Status, Healthcheck, letzte Startzeit, Laufzeit seit diesem Start und automatische Neustartanzahl der Growboss-Compose-Dienste. Gestoppte oder fehlende Container haben keine aktive Laufzeit; optionale Simulatoren erscheinen nur, wenn vorhanden. checkedAt bezeichnet den letzten Docker-Abruf. Die Daten sind höchstens fünf Sekunden gecacht. Ohne eingerichteten Monitor oder bei Docker-Ausfall ist available false und containers leer; keine älteren Werte werden als aktuell ausgegeben. Es werden weder Docker-Zugangsdaten, Containerumgebungen noch Logs offengelegt. Der Endpunkt kann keine Container steuern.',
    apiTags.system,
    reference('ContainerMonitor'),
  )
  @ApiErrors()
  status() {
    return this.monitor.status();
  }
}
