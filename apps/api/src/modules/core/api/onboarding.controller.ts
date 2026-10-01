import { Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { OnboardingService } from '../application/onboarding.service';
import { ApiEndpoint, ApiErrors, apiTags } from '../../../common/openapi';
import { reference } from '../../../common/openapi-schemas';

@Controller('onboarding')
export class OnboardingController {
  constructor(@Inject(OnboardingService) private readonly onboarding: OnboardingService) {}

  @Get()
  @ApiEndpoint(
    'Onboarding-Status abrufen',
    'Liefert den persistenten Einrichtungsstatus dieser Installation. Ohne Abschlussmarker ist completed false und completedAt null. Der Abruf schreibt keine Daten und verändert weder Pflanzen noch Geräte, Zeitpläne oder Zugangsdaten. Ein einmal gesetzter Marker bleibt bei API-Neustarts und erneutem Seed erhalten.',
    apiTags.onboarding,
    reference('OnboardingState'),
    200,
    { completed: false, completedAt: null },
  )
  @ApiErrors()
  getState() {
    return this.onboarding.getState();
  }

  @Post('complete')
  @HttpCode(200)
  @ApiEndpoint(
    'Onboarding als abgeschlossen markieren',
    'Speichert den ersten Abschlusszeitpunkt dauerhaft in PostgreSQL. Erfordert keinen Request-Body und ist idempotent: Wiederholte oder gleichzeitige Aufrufe behalten completedAt bei. Es sind weder Hardware noch Pflanzenzuweisung oder aktive MQTT-Verbindung nötig. Der Aufruf verändert keine bestehende Konfiguration und löst keine Aktorcommands aus. Die Einführung kann später in den Einstellungen erneut geöffnet werden; dafür muss der Abschlussmarker nicht zurückgesetzt werden.',
    apiTags.onboarding,
    reference('OnboardingState'),
    200,
    { completed: true, completedAt: '2026-10-01T13:21:00.000Z' },
  )
  @ApiErrors({ 400: ['VALIDATION_ERROR'], 413: ['PAYLOAD_TOO_LARGE'] })
  complete() {
    return this.onboarding.complete();
  }
}
