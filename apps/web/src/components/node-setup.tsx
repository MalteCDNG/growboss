'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  defaultNodeHardware,
  hotspotConfigurationSchema,
  nodeNetworkSchema,
  nodeProvisionRequestSchema,
  nodeUpdateSchema,
  type Board,
  type FirmwareBuild,
  type HotspotStatus,
  type NodeHardware,
  type NodeSetup,
  type ProvisionNodeResponse,
} from '@growboss/contracts';
import { Add, Close, DownloadOutlined, EditOutlined } from '@mui/icons-material';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  LinearProgress,
  MenuItem,
  Radio,
  RadioGroup,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { api, json } from '@/lib/api';
import type { Node } from '@/lib/types';
import { QueryState, StatusChip } from './common';
import { NodeHardwareFields } from './node-hardware';

const titles = ['Name & Board', 'Netzwerk', 'Hardware', 'Firmware & Verbindung'];
type Props = { existingNode?: Node; onClose: () => void; onSelected?: (node: Node) => void };
const hardwareMessage = (path: (string | number)[]) => {
  const label = { soil: 'Bodenfeuchte', tank: 'Tank', pump: 'Pumpe', light: 'Licht' }[
    String(path[1]) as 'soil' | 'tank' | 'pump' | 'light'
  ];
  if (path[0] === 'hardware' && path[2] === 'pin')
    return `${label}: GPIO muss zum Board passen und für aktive Geräte eindeutig sein.`;
  if (path[0] === 'hardware')
    return `${label}: Kalibrierung und Werte prüfen. Pumpe benötigt den Tanksensor.`;
  return 'Bitte Name, Board, Netzwerk und Hardwarewerte prüfen.';
};

export function NodeSetupWizard({ existingNode, onClose, onSelected }: Props) {
  const client = useQueryClient();
  const setup = useQuery({
    queryKey: ['node-setup'],
    queryFn: () => api<NodeSetup>('/node-setup'),
    retry: false,
    refetchInterval: false,
  });
  const cachedBuild = existingNode
    ? client.getQueryData<FirmwareBuild>(['node-build', existingNode.id])
    : undefined;
  const [step, setStep] = useState(cachedBuild && cachedBuild.status !== 'FAILED' ? 3 : 0);
  const [displayName, setDisplayName] = useState(existingNode?.displayName ?? '');
  const [board, setBoard] = useState<Board>(existingNode?.board ?? 'esp32');
  const [hardware, setHardware] = useState<NodeHardware>(
    existingNode?.hardware ?? defaultNodeHardware(existingNode?.board ?? 'esp32', true),
  );
  const [mode, setMode] = useState<'wifi' | 'hotspot'>('wifi');
  const [ssid, setSsid] = useState('');
  const [password, setPassword] = useState('');
  const [mqttHost, setMqttHost] = useState('');
  const [mqttPort, setMqttPort] = useState(1883);
  const [hotspotSsid, setHotspotSsid] = useState('');
  const [hotspotPassword, setHotspotPassword] = useState('');
  const [hotspotBusy, setHotspotBusy] = useState(false);
  const [hotspotError, setHotspotError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [target, setTarget] = useState<Node | null>(existingNode ?? null);
  const [buildId, setBuildId] = useState<string | null>(cachedBuild?.id ?? null);
  const requestId = useRef<string | null>(null);
  const protectedWifi = useRef(false);
  const networkInitialized = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    heading.current?.focus();
  }, [step]);
  useEffect(() => {
    if (!setup.data || networkInitialized.current) return;
    networkInitialized.current = true;
    setMqttHost(setup.data.mqtt.hostSuggestion);
    setMqttPort(setup.data.mqtt.port);
    setHotspotSsid(setup.data.hotspot.ssid ?? '');
  }, [setup.data]);
  const build = useQuery({
    queryKey: ['firmware-build', buildId],
    queryFn: () => api<FirmwareBuild>(`/firmware-builds/${buildId}`),
    enabled: Boolean(buildId),
    refetchInterval: (query) =>
      !query.state.data || ['QUEUED', 'BUILDING'].includes(query.state.data.status) ? 2000 : false,
  });
  const nodes = useQuery({
    queryKey: ['nodes'],
    queryFn: () => api<Node[]>('/nodes'),
    enabled: Boolean(target && step === 3),
    refetchInterval: target && step === 3 ? 2000 : false,
  });
  const actual = nodes.data?.find((node) => node.id === target?.id) ?? target;
  const download =
    build.data?.status === 'READY' &&
    build.data.downloadUrl === `/firmware-builds/${build.data.id}/download`
      ? `/api${build.data.downloadUrl}`
      : null;
  const network = () => (mode === 'wifi' ? { mode, ssid, password, mqttHost, mqttPort } : { mode });
  const changeBoard = (next: Board) => {
    const defaults = defaultNodeHardware(next);
    setBoard(next);
    setHardware({
      soil: { ...hardware.soil, pin: defaults.soil.pin },
      tank: { ...hardware.tank, pin: defaults.tank.pin },
      pump: { ...hardware.pump, pin: defaults.pump.pin },
      light: { ...hardware.light, pin: defaults.light.pin },
    });
  };
  const next = () => {
    setError('');
    if (step === 0 && !nodeUpdateSchema.safeParse({ displayName }).success) {
      setError('Bitte einen Namen mit 1–120 Zeichen eingeben.');
      return;
    }
    if (step === 1) {
      if (mode === 'hotspot' && !setup.data?.hotspot.active) {
        setError('Bitte den Hotspot zuerst starten oder vorhandenes WLAN wählen.');
        return;
      }
      if (mode === 'wifi' && !mqttHost.trim()) {
        setError('Bitte die erreichbare MQTT-IP oder den Hostnamen des Controllers eingeben.');
        return;
      }
      if (!nodeNetworkSchema.safeParse(network()).success) {
        setError(
          'Bitte WLAN-Name, Passwort (leer oder 8–63 ASCII-Zeichen), MQTT-IP/Hostname und Port prüfen.',
        );
        return;
      }
      if (mode === 'wifi' && /^(localhost|127\.|::1$)/i.test(mqttHost.trim())) {
        setError('MQTT benötigt die Netzwerkadresse des Controllers, z. B. seine Raspberry-Pi-IP.');
        return;
      }
    }
    setStep((current) => current + 1);
  };
  const startHotspot = async () => {
    const parsed = hotspotConfigurationSchema.safeParse({
      ssid: hotspotSsid,
      password: hotspotPassword,
    });
    if (!parsed.success) {
      setHotspotError(
        'Hotspot-Name bis 32 UTF-8-Bytes und Passwort mit 8–63 ASCII-Zeichen eingeben.',
      );
      return;
    }
    setHotspotBusy(true);
    setHotspotError('');
    const sending = api<HotspotStatus>('/hotspot', { method: 'POST', body: json(parsed.data) });
    setHotspotPassword('');
    try {
      const status = await sending;
      client.setQueryData(['hotspot'], status);
      client.setQueryData<NodeSetup>(['node-setup'], (current) =>
        current ? { ...current, hotspot: status } : current,
      );
    } catch (failure) {
      if (mounted.current)
        setHotspotError(
          failure instanceof Error ? failure.message : 'Hotspot konnte nicht gestartet werden.',
        );
    } finally {
      if (mounted.current) setHotspotBusy(false);
    }
  };
  const createFirmware = async () => {
    setError('');
    if (!setup.data?.builder.available) {
      setError(
        setup.data?.builder.message ?? 'Firmware-Erstellung ist auf diesem Server nicht verfügbar.',
      );
      return;
    }
    if (requestId.current && protectedWifi.current && mode === 'wifi' && !password) {
      setError('Bitte das WLAN-Passwort für die Wiederholung erneut eingeben.');
      return;
    }
    const id = requestId.current ?? crypto.randomUUID();
    const parsed = nodeProvisionRequestSchema.safeParse({
      requestId: id,
      displayName,
      board,
      network: network(),
      hardware,
    });
    if (!parsed.success) {
      setError(hardwareMessage(parsed.error.issues[0].path));
      return;
    }
    requestId.current = id;
    protectedWifi.current = mode === 'wifi' && Boolean(password);
    setBusy(true);
    // Secrets are dispatched directly, never stored as React Query mutation variables.
    const path = target ? `/nodes/${target.id}/firmware` : '/nodes/provision';
    const sending = api<ProvisionNodeResponse>(path, { method: 'POST', body: json(parsed.data) });
    setPassword('');
    setHotspotPassword('');
    setStep(3);
    try {
      const result = await sending;
      client.setQueryData<Node[]>(['nodes'], (current = []) => [
        ...current.filter((node) => node.id !== result.node.id),
        result.node,
      ]);
      client.setQueryData(['firmware-build', result.build.id], result.build);
      client.setQueryData(['node-build', result.node.id], result.build);
      if (mounted.current) {
        setTarget(result.node);
        setBuildId(result.build.id);
      }
    } catch (failure) {
      if (mounted.current)
        setError(
          failure instanceof Error ? failure.message : 'Firmware konnte nicht angefordert werden.',
        );
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const close = () => {
    setPassword('');
    setHotspotPassword('');
    onClose();
  };
  const finish = () => {
    if (actual) onSelected?.(actual);
    close();
  };
  const restart = () => {
    requestId.current = null;
    protectedWifi.current = false;
    setBuildId(null);
    setError('');
    setPassword('');
    setStep(0);
  };
  return (
    <Dialog
      open
      onClose={busy || hotspotBusy ? undefined : close}
      disableEscapeKeyDown={busy || hotspotBusy}
      maxWidth="md"
      fullWidth
      sx={{
        '& .MuiDialog-paper': {
          maxWidth: 760,
          m: { xs: 1.5, sm: 4 },
          width: { xs: 'calc(100% - 24px)', sm: 'calc(100% - 64px)' },
        },
      }}
    >
      <DialogTitle component="div" sx={{ px: { xs: 2.5, sm: 3.5 }, pt: 2.5, pb: 1.5 }}>
        <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}>
          <Typography component="h2" sx={{ fontWeight: 600, fontSize: 22 }}>
            {existingNode ? 'Neue Firmware' : 'Node hinzufügen'}
          </Typography>
          <IconButton
            aria-label="Assistent schließen"
            disabled={busy || hotspotBusy}
            onClick={close}
          >
            <Close />
          </IconButton>
        </Stack>
        <Typography variant="caption" color="text.secondary">
          Schritt {step + 1} von 4
        </Typography>
        <LinearProgress
          variant="determinate"
          value={(step + 1) * 25}
          aria-label="Node-Einrichtung"
          sx={{ height: 3, mt: 1.5 }}
        />
      </DialogTitle>
      <DialogContent
        sx={{
          px: { xs: 2.5, sm: 3.5 },
          '& .MuiInputBase-root': { minHeight: 44 },
          '& .MuiFormControlLabel-root': { minHeight: 44 },
          pb: 1,
        }}
      >
        <Typography
          ref={heading}
          component="h3"
          tabIndex={-1}
          sx={{ fontSize: 18, fontWeight: 600, my: 2, outline: 'none' }}
        >
          {titles[step]}
        </Typography>
        {step < 3 && (
          <QueryState
            loading={setup.isPending}
            error={setup.error}
            retry={() => {
              void setup.refetch();
            }}
          />
        )}
        {setup.data && step === 0 && (
          <Stack spacing={2.5}>
            {target && (
              <Typography variant="caption" color="text.secondary">
                {target.nodeKey} · {target.firmwareVersion ?? 'Noch keine Firmware gemeldet'}
              </Typography>
            )}
            <TextField
              label="Node-Name"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              autoComplete="off"
            />
            <TextField
              select
              label="Board"
              value={board}
              onChange={(event) => changeBoard(event.target.value as Board)}
            >
              {setup.data.boards.map((item) => (
                <MenuItem key={item.id} value={item.id}>
                  {item.name}
                </MenuItem>
              ))}
            </TextField>
            <Typography variant="caption" color="text.secondary">
              Standard: ESP32 DevKit / WROOM. Für ein anderes Board die passende Variante wählen.
            </Typography>
            {!setup.data.builder.available && (
              <Alert severity="warning">
                {setup.data.builder.message ?? 'Firmware-Erstellung ist derzeit nicht verfügbar.'}
              </Alert>
            )}
          </Stack>
        )}
        {setup.data && step === 1 && (
          <Stack spacing={2.5}>
            <RadioGroup
              value={mode}
              onChange={(event) => {
                const next = event.target.value as 'wifi' | 'hotspot';
                setMode(next);
                setPassword('');
              }}
            >
              <FormControlLabel value="wifi" control={<Radio />} label="Vorhandenes WLAN" />
              <FormControlLabel
                value="hotspot"
                control={<Radio />}
                label="Raspberry-Pi-Hotspot"
                disabled={!setup.data.hotspot.available}
              />
            </RadioGroup>
            {!setup.data.hotspot.available && (
              <Typography variant="caption" color="text.secondary">
                {setup.data.hotspot.message ??
                  'Hotspot steht nur auf einem eingerichteten Raspberry Pi zur Verfügung.'}
              </Typography>
            )}
            {mode === 'wifi' && (
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                <TextField
                  label="WLAN-Name (SSID)"
                  value={ssid}
                  onChange={(event) => setSsid(event.target.value)}
                  autoComplete="off"
                />
                <TextField
                  label="WLAN-Passwort"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete="new-password"
                  helperText="Leer für offenes WLAN"
                />
              </Stack>
            )}
            {mode === 'hotspot' &&
              (setup.data.hotspot.active ? (
                <Alert severity="success">
                  Hotspot aktiv · {setup.data.hotspot.ssid} · {setup.data.hotspot.address}
                </Alert>
              ) : (
                <Stack spacing={2}>
                  <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                    <TextField
                      label="Hotspot-Name"
                      value={hotspotSsid}
                      onChange={(event) => setHotspotSsid(event.target.value)}
                      disabled={hotspotBusy}
                    />
                    <TextField
                      label="Hotspot-Passwort"
                      type="password"
                      autoComplete="new-password"
                      value={hotspotPassword}
                      onChange={(event) => setHotspotPassword(event.target.value)}
                      disabled={hotspotBusy}
                    />
                  </Stack>
                  <Button
                    variant="outlined"
                    onClick={() => {
                      void startHotspot();
                    }}
                    disabled={hotspotBusy}
                  >
                    {hotspotBusy ? 'Hotspot wird gestartet…' : 'Hotspot starten'}
                  </Button>
                  {hotspotError && <Alert severity="error">{hotspotError}</Alert>}
                </Stack>
              ))}
            {mode === 'wifi' && (
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                <TextField
                  label="MQTT-IP / Hostname"
                  value={mqttHost}
                  onChange={(event) => setMqttHost(event.target.value)}
                  helperText="Controller-Adresse, die der Node im WLAN erreicht"
                />
                <TextField
                  label="MQTT-Port"
                  type="number"
                  value={mqttPort}
                  onChange={(event) => setMqttPort(Number(event.target.value))}
                  slotProps={{ htmlInput: { min: 1, max: 65535, step: 1 } }}
                  sx={{ maxWidth: { sm: 160 } }}
                />
              </Stack>
            )}
          </Stack>
        )}
        {setup.data && step === 2 && (
          <Stack spacing={2.5}>
            <NodeHardwareFields board={board} value={hardware} onChange={setHardware} />
            {!setup.data.builder.available && (
              <Alert severity="warning">
                {setup.data.builder.message ?? 'Firmware-Erstellung ist nicht verfügbar.'}
              </Alert>
            )}
          </Stack>
        )}
        {step === 3 && (
          <Stack spacing={2.5}>
            {(busy || (build.data && ['QUEUED', 'BUILDING'].includes(build.data.status))) && (
              <Box>
                <LinearProgress sx={{ mb: 1.5 }} />
                <Typography variant="body2" role="status">
                  {busy
                    ? 'Node wird eingerichtet…'
                    : build.data?.status === 'QUEUED'
                      ? 'Firmware wartet auf Erstellung…'
                      : 'Firmware wird erstellt…'}
                </Typography>
              </Box>
            )}
            <QueryState
              loading={Boolean(buildId) && build.isPending}
              error={build.error}
              retry={() => {
                void build.refetch();
              }}
            />
            {download && (
              <>
                <Button
                  component="a"
                  href={download}
                  variant="contained"
                  startIcon={<DownloadOutlined />}
                  sx={{ alignSelf: { sm: 'flex-start' } }}
                >
                  Firmware-ZIP herunterladen
                </Button>
                <Box sx={{ bgcolor: '#f6f9f5', borderRadius: 1, p: 2 }}>
                  <Typography variant="body2" fontWeight={600} mb={1}>
                    Per USB flashen
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    1. ZIP entpacken und Node per USB anschließen.
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    2. Den Befehl in FLASHEN.md für dein Board ausführen.
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    3. Node neu starten; er verbindet sich mit WLAN und MQTT.
                  </Typography>
                </Box>
              </>
            )}
            {build.data?.status === 'FAILED' && (
              <Alert severity="error">
                {build.data.errorMessage ?? 'Firmware-Erstellung fehlgeschlagen.'}
              </Alert>
            )}
            {actual && (
              <Box>
                <Stack direction="row" gap={1.5} alignItems="center" flexWrap="wrap">
                  <Typography variant="body2" fontWeight={600}>
                    {actual.displayName} · {actual.nodeKey}
                  </Typography>
                  <StatusChip status={actual.status} />
                </Stack>
                <Typography variant="caption" color="text.secondary" display="block" mt={1}>
                  {actual.status === 'ONLINE'
                    ? `Gemeldete Firmware: ${actual.firmwareVersion ?? 'Unbekannt'}`
                    : 'Warte auf Verbindung nach dem Flashen. Du kannst den Node später verbinden.'}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  Neue Aktoren gibst du unter Geräte ausdrücklich frei; bestehende Freigaben bleiben
                  erhalten.
                </Typography>
              </Box>
            )}
            {nodes.error && (
              <Alert severity="warning">
                Node-Status konnte nicht geladen werden.{' '}
                <Button
                  onClick={() => {
                    void nodes.refetch();
                  }}
                >
                  Erneut laden
                </Button>
              </Alert>
            )}
            {error && !buildId && !busy && (
              <>
                {mode === 'wifi' && (
                  <TextField
                    label="WLAN-Passwort erneut eingeben"
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="new-password"
                    helperText="Passwort wurde nach dem Senden gelöscht; leer für offenes WLAN."
                  />
                )}
                <Button
                  variant="outlined"
                  onClick={() => {
                    void createFirmware();
                  }}
                >
                  Erneut anfordern
                </Button>
              </>
            )}
          </Stack>
        )}
        {(step === 2 || step === 3) && (
          <Typography variant="caption" color="text.secondary" display="block" mt={2.5}>
            Firmware enthält private WLAN-/MQTT-Zugangsdaten. ZIP nur für deinen Node aufbewahren.
          </Typography>
        )}
        {error && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {error}
          </Alert>
        )}
      </DialogContent>
      <DialogActions
        sx={{
          px: { xs: 2.5, sm: 3.5 },
          py: 2.5,
          gap: 1,
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          '& > :not(style) ~ :not(style)': { ml: 0 },
        }}
      >
        {step > 0 && step < 3 ? (
          <Button
            onClick={() => {
              setError('');
              setStep((current) => current - 1);
            }}
            disabled={hotspotBusy}
          >
            Zurück
          </Button>
        ) : (
          <Button onClick={close} disabled={busy || hotspotBusy}>
            Schließen
          </Button>
        )}
        {step < 2 && (
          <Button variant="contained" onClick={next} disabled={!setup.data || hotspotBusy}>
            Weiter
          </Button>
        )}
        {step === 2 && (
          <Button
            variant="contained"
            onClick={() => {
              void createFirmware();
            }}
            disabled={!setup.data?.builder.available || busy}
          >
            Firmware erstellen
          </Button>
        )}
        {step === 3 && build.data?.status === 'FAILED' && (
          <Button variant="outlined" onClick={restart}>
            Konfiguration anpassen
          </Button>
        )}
        {step === 3 && actual && build.data?.status === 'READY' && (
          <Button variant={actual.status === 'ONLINE' ? 'contained' : 'outlined'} onClick={finish}>
            {actual.status === 'ONLINE' ? 'Node verwenden' : 'Später verbinden'}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

export function NodeSetupButton({
  onSelected,
  existingNode,
}: {
  onSelected?: (node: Node) => void;
  existingNode?: Node;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant={existingNode ? 'text' : 'outlined'}
        startIcon={existingNode ? undefined : <Add />}
        onClick={() => setOpen(true)}
      >
        {existingNode ? 'Neue Firmware' : 'Node hinzufügen'}
      </Button>
      {open && (
        <NodeSetupWizard
          existingNode={existingNode}
          onSelected={onSelected}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function NodeRenameButton({ node }: { node: Node }) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(node.displayName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    const parsed = nodeUpdateSchema.safeParse({ displayName: name });
    if (!parsed.success) {
      setError('Bitte einen Namen mit 1–120 Zeichen eingeben.');
      return;
    }
    if (parsed.data.displayName === node.displayName) {
      setOpen(false);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api<Node>(`/nodes/${node.id}`, { method: 'PATCH', body: json(parsed.data) });
      void client.invalidateQueries({ queryKey: ['nodes'] });
      setOpen(false);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : 'Name konnte nicht gespeichert werden.',
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        startIcon={<EditOutlined sx={{ fontSize: 18 }} />}
        onClick={() => {
          setName(node.displayName);
          setError('');
          setOpen(true);
        }}
      >
        Umbenennen
      </Button>
      <Dialog open={open} onClose={busy ? undefined : () => setOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>Node umbenennen</DialogTitle>
        <DialogContent>
          <TextField
            label="Node-Name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={busy}
            sx={{ mt: 1 }}
          />
          {error && (
            <Alert severity="error" sx={{ mt: 2 }}>
              {error}
            </Alert>
          )}
        </DialogContent>
        <DialogActions sx={{ p: 2 }}>
          <Button onClick={() => setOpen(false)} disabled={busy}>
            Abbrechen
          </Button>
          <Button
            variant="contained"
            onClick={() => {
              void save();
            }}
            disabled={busy}
          >
            {busy ? 'Wird gespeichert…' : 'Speichern'}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
