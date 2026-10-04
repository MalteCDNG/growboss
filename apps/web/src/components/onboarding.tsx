'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { OnboardingState } from '@growboss/contracts';
import {
  CheckCircleOutline,
  SensorsOutlined,
  WaterDropOutlined,
  WbSunnyOutlined,
} from '@mui/icons-material';
import { Alert, Box, Button, Divider, LinearProgress, Stack, Typography } from '@mui/material';
import { api } from '@/lib/api';
import type { Health, LightSchedule, Node, Plant, Settings } from '@/lib/types';
import { QueryState, StatusChip } from './common';
import { OnboardingPlant } from './onboarding-plant';
import { OnboardingDevices } from './onboarding-devices';
import { OnboardingLight } from './onboarding-light';
import { NodeSetupButton } from './node-setup';
import { AnimatedPanel, motion } from './motion';

const steps = [
  'Willkommen',
  'System prüfen',
  'Pflanze wählen',
  'Geräte freigeben',
  'Licht planen',
  'Alles bereit',
];

function SystemCheck({ onDone, onBack }: { onDone: () => void; onBack: () => void }) {
  const health = useQuery({ queryKey: ['health'], queryFn: () => api<Health>('/health') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  const nodes = useQuery({ queryKey: ['nodes'], queryFn: () => api<Node[]>('/nodes') });
  const error = health.error ?? settings.error ?? nodes.error;
  const ready = Boolean(health.data && settings.data && nodes.data);
  const hardware =
    health.data?.mqtt === 'connected' && nodes.data?.some((node) => node.status === 'ONLINE');
  return (
    <Stack spacing={2.5}>
      <QueryState
        loading={!ready && !error}
        error={error}
        retry={() => {
          void health.refetch();
          void settings.refetch();
          void nodes.refetch();
        }}
      />
      {ready && (
        <>
          <Stack spacing={1.5}>
            {[
              ['Datenbank', health.data!.database === 'up' ? 'Verbunden' : 'Nicht verfügbar'],
              ['MQTT', health.data!.mqtt === 'connected' ? 'Verbunden' : 'Nicht verbunden'],
              [
                'Nodes',
                `${nodes.data!.filter((node) => node.status === 'ONLINE').length} / ${nodes.data!.length} online`,
              ],
            ].map(([label, value]) => (
              <Stack
                key={label}
                direction="row"
                justifyContent="space-between"
                gap={2}
                sx={{ py: 1, borderBottom: 1, borderColor: 'divider' }}
              >
                <Typography variant="body2" color="text.secondary">
                  {label}
                </Typography>
                <Typography variant="body2" fontWeight={600}>
                  {value}
                </Typography>
              </Stack>
            ))}
          </Stack>
          {nodes.data!.map((node) => (
            <Stack
              key={node.id}
              direction="row"
              justifyContent="space-between"
              alignItems="center"
              gap={1}
            >
              <Typography variant="body2">
                {node.displayName} · {node.nodeKey}
              </Typography>
              <StatusChip status={node.status} />
            </Stack>
          ))}
          <Box sx={{ alignSelf: 'flex-start' }}>
            <NodeSetupButton />
          </Box>
          <Typography variant="body2" color="text.secondary">
            Nodes melden sich automatisch über MQTT. Broker und Zugangsdaten werden auf dem Server
            eingerichtet.
          </Typography>
          {!hardware && (
            <Alert severity="info">
              Du kannst ohne Hardware fortfahren und deinen Node später verbinden.
            </Alert>
          )}
          <Box sx={{ bgcolor: '#f6f9f5', borderRadius: 1, p: 2 }}>
            <Typography variant="body2" fontWeight={600}>
              Sicherheit bleibt beim Controller
            </Typography>
            <Typography variant="body2" color="text.secondary" mt={0.5}>
              Tankstatus, Laufzeit, Cooldown und Tageslimit werden geprüft. Globale Grenzen und
              Zugangsdaten verwaltest du in der Server-Konfiguration.
            </Typography>
            {typeof settings.data!.safety.sensorFreshnessSeconds === 'number' && (
              <Typography variant="caption" color="text.secondary">
                Messwerte aktuell bis {settings.data!.safety.sensorFreshnessSeconds} s.
              </Typography>
            )}
          </Box>
        </>
      )}
      <Stack direction={{ xs: 'column-reverse', sm: 'row' }} justifyContent="space-between" gap={1}>
        <Button onClick={onBack}>Zurück</Button>
        <Button
          variant="contained"
          onClick={onDone}
          disabled={!ready || health.data?.database !== 'up'}
        >
          {hardware ? 'Weiter' : 'Später verbinden'}
        </Button>
      </Stack>
    </Stack>
  );
}

function Review({ plant, onBack }: { plant: Plant | null; onBack: () => void }) {
  const client = useQueryClient();
  const router = useRouter();
  const selected = useQuery({
    queryKey: ['plant', plant?.id],
    queryFn: () => api<Plant>(`/plants/${plant!.id}`),
    enabled: Boolean(plant),
    staleTime: 0,
  });
  const schedule = useQuery({
    queryKey: ['light-schedule', plant?.id],
    queryFn: () => api<LightSchedule | null>(`/plants/${plant!.id}/light-schedule`),
    enabled: Boolean(plant),
    staleTime: 0,
  });
  const error = selected.error ?? schedule.error;
  const ready =
    !plant ||
    Boolean(
      selected.data &&
      schedule.data !== undefined &&
      !error &&
      !selected.isFetching &&
      !schedule.isFetching,
    );
  const actual = selected.data;
  const complete = useMutation({
    retry: false,
    mutationFn: () => api<OnboardingState>('/onboarding/complete', { method: 'POST' }),
    onSuccess: (state) => {
      client.setQueryData(['onboarding'], state);
      router.replace('/');
    },
  });
  return (
    <Stack spacing={2.5}>
      <QueryState
        loading={!ready && !error}
        error={error}
        retry={() => {
          void selected.refetch();
          void schedule.refetch();
        }}
      />
      {ready && (
        <>
          <Stack direction="row" gap={1.5} alignItems="center">
            <CheckCircleOutline color="success" />
            <Typography>Deine gespeicherte Konfiguration</Typography>
          </Stack>
          <Box sx={{ bgcolor: '#f6f9f5', p: 2.5, borderRadius: 1 }}>
            <Stack spacing={2} divider={<Divider />}>
              <Box>
                <Typography variant="caption" color="text.secondary">
                  Pflanze
                </Typography>
                <Typography variant="body2" fontWeight={600}>
                  {actual ? `${actual.name} · ${actual.species}` : 'Später einrichten'}
                </Typography>
                {actual && (
                  <Typography variant="caption" color="text.secondary">
                    Profil: {actual.profileKey}
                  </Typography>
                )}
              </Box>
              <Box>
                <Typography variant="caption" color="text.secondary">
                  Node & Geräte
                </Typography>
                <Typography variant="body2">
                  {actual?.node
                    ? `${actual.node.displayName} · ${actual.node.devices.filter((device) => device.enabled).length} von ${actual.node.devices.length} freigegeben`
                    : 'Später verbinden'}
                </Typography>
                {actual?.node && (
                  <Box mt={0.75}>
                    <StatusChip status={actual.node.status} />
                  </Box>
                )}
                {actual?.node?.devices
                  .filter((device) => device.type.includes('pump'))
                  .map((device) => (
                    <Typography
                      key={device.id}
                      variant="caption"
                      color="text.secondary"
                      display="block"
                      mt={0.5}
                    >
                      {device.name}:{' '}
                      {typeof device.metadata.calibrationMlPerSecond === 'number'
                        ? `${device.metadata.calibrationMlPerSecond} ml/s`
                        : 'Förderleistung fehlt'}
                    </Typography>
                  ))}
              </Box>
              <Box>
                <Typography variant="caption" color="text.secondary">
                  Lichtplan
                </Typography>
                <Typography variant="body2">
                  {schedule.data
                    ? `${schedule.data.enabled ? 'Aktiv' : 'Inaktiv'} · ${schedule.data.startTime}–${schedule.data.endTime} · ${schedule.data.brightnessPercent} %`
                    : 'Noch kein Plan'}
                </Typography>
                {schedule.data && (
                  <Typography variant="caption" color="text.secondary">
                    {schedule.data.timezone}
                  </Typography>
                )}
              </Box>
            </Stack>
          </Box>
          <Typography variant="body2" color="text.secondary">
            Messwerte und manuelle Steuerung findest du in den Pflanzendetails. Automationen legst
            du dort gezielt an.
          </Typography>
        </>
      )}
      {complete.error && <Alert severity="error">{complete.error.message}</Alert>}
      <Stack direction={{ xs: 'column-reverse', sm: 'row' }} justifyContent="space-between" gap={1}>
        <Button onClick={onBack} disabled={complete.isPending}>
          Zurück
        </Button>
        <Button
          variant="contained"
          onClick={() => complete.mutate()}
          disabled={!ready || complete.isPending}
        >
          {complete.isPending ? 'Wird abgeschlossen…' : 'Einrichtung abschließen'}
        </Button>
      </Stack>
    </Stack>
  );
}

export function OnboardingWizard() {
  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState<'forward' | 'back'>('forward');
  const [plant, setPlant] = useState<Plant | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const state = useQuery({
    queryKey: ['onboarding'],
    queryFn: () => api<OnboardingState>('/onboarding'),
    retry: false,
    staleTime: Infinity,
    refetchInterval: false,
  });
  useEffect(() => {
    title.current?.focus();
  }, [step]);
  const next = () => {
    setDirection('forward');
    setStep((current) => current + 1);
  };
  const back = () => {
    setDirection('back');
    setStep((current) => current - 1);
  };
  return (
    <Box sx={{ maxWidth: 780, mx: 'auto' }}>
      <Typography
        component="h1"
        sx={{ fontSize: { xs: 28, sm: 32 }, fontWeight: 600, letterSpacing: '-.04em', mb: 2.5 }}
      >
        Einrichtung
      </Typography>
      <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1} mb={1.25}>
        <Typography variant="caption" color="text.secondary" aria-live="polite">
          Schritt {step + 1} von {steps.length}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {steps[step]}
        </Typography>
      </Stack>
      <LinearProgress
        variant="determinate"
        value={((step + 1) / steps.length) * 100}
        aria-label="Einrichtungsfortschritt"
        sx={{ height: 3, borderRadius: 1, mb: 3 }}
      />
      <Box
        sx={{
          border: 1,
          borderColor: 'divider',
          borderRadius: 1,
          p: { xs: 2.5, sm: 3.5 },
          minWidth: 0,
          '& .MuiInputBase-root': { minHeight: 44 },
          '& .MuiFormControlLabel-root': { minHeight: 44 },
        }}
      >
        <AnimatedPanel transitionKey={step} direction={direction}>
          <Typography
            ref={title}
            component="h2"
            tabIndex={-1}
            sx={{ fontSize: 22, fontWeight: 600, mb: 2.5, outline: 'none' }}
          >
            {steps[step]}
          </Typography>
          {step === 0 && (
            <Stack spacing={2.5}>
              <QueryState
                loading={state.isPending}
                error={state.error}
                retry={() => {
                  void state.refetch();
                }}
              />
              {state.data && (
                <>
                  <Typography color="text.secondary" variant="body2">
                    In wenigen Schritten richtest du deinen Garten ein. Vorhandene Einstellungen
                    bleiben erhalten.
                  </Typography>
                  <Stack spacing={2}>
                    {[
                      {
                        icon: <WaterDropOutlined />,
                        title: 'Bewässerung',
                        text: 'Wassermenge in ml · vom Node bestätigt',
                      },
                      {
                        icon: <WbSunnyOutlined />,
                        title: 'Licht',
                        text: 'Lichtzeiten und Helligkeit',
                      },
                      {
                        icon: <SensorsOutlined />,
                        title: 'Messdaten',
                        text: 'Livewerte mit Status und Messzeit',
                      },
                    ].map((item, index) => (
                      <Stack
                        key={item.title}
                        className="gb-reveal"
                        style={{ animationDelay: motion.stagger(index + 1) }}
                        direction="row"
                        gap={1.5}
                        alignItems="center"
                      >
                        <Box color="primary.main" sx={{ display: 'flex' }}>
                          {item.icon}
                        </Box>
                        <Box>
                          <Typography variant="body2" fontWeight={600}>
                            {item.title}
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            {item.text}
                          </Typography>
                        </Box>
                      </Stack>
                    ))}
                  </Stack>
                  {state.data.completed && (
                    <Typography variant="caption" color="text.secondary">
                      Einrichtung bereits abgeschlossen · du kannst sie erneut durchgehen.
                    </Typography>
                  )}
                  <Button variant="contained" onClick={next} sx={{ alignSelf: { sm: 'flex-end' } }}>
                    Einrichtung starten
                  </Button>
                </>
              )}
            </Stack>
          )}
          {step === 1 && <SystemCheck onDone={next} onBack={back} />}
          {step === 2 && (
            <OnboardingPlant
              selected={plant}
              onDone={(selected) => {
                setPlant(selected);
                next();
              }}
              onBack={back}
            />
          )}
          {step === 3 && <OnboardingDevices plant={plant} onDone={next} onBack={back} />}
          {step === 4 && <OnboardingLight plant={plant} onDone={next} onBack={back} />}
          {step === 5 && <Review plant={plant} onBack={back} />}
        </AnimatedPanel>
      </Box>
    </Box>
  );
}
