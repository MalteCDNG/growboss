'use client';

import { boardPinPolicy, type Board, type NodeHardware } from '@growboss/contracts';
import { ExpandMore } from '@mui/icons-material';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  FormControlLabel,
  MenuItem,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';

export function NodeHardwareFields({
  board,
  value,
  onChange,
}: {
  board: Board;
  value: NodeHardware;
  onChange: (hardware: NodeHardware) => void;
}) {
  const labels = { soil: 'Bodenfeuchte', tank: 'Tankfüllstand', pump: 'Pumpe', light: 'Licht' };
  const toggle = (key: keyof NodeHardware, enabled: boolean) => {
    const next = { ...value, [key]: { ...value[key], enabled } };
    if (key === 'tank' && !enabled) next.pump = { ...next.pump, enabled: false };
    onChange(next);
  };
  return (
    <Stack spacing={2}>
      <Typography variant="body2" color="text.secondary">
        Wähle deine angeschlossene Hardware. Die Auswahl gibt Aktoren noch nicht frei.
      </Typography>
      {(['soil', 'tank', 'pump', 'light'] as const).map((key) => (
        <Stack
          key={key}
          direction="row"
          alignItems="center"
          justifyContent="space-between"
          gap={{ xs: 1, sm: 2 }}
          sx={{ flexWrap: { xs: 'wrap', sm: 'nowrap' } }}
        >
          <FormControlLabel
            label={labels[key]}
            sx={{
              minHeight: 44,
              minWidth: 0,
              mr: { xs: 0, sm: 2 },
              flexShrink: { xs: 0, sm: 1 },
              '& .MuiFormControlLabel-label': { whiteSpace: 'nowrap' },
            }}
            control={
              <Switch
                checked={value[key].enabled}
                onChange={(event) => toggle(key, event.target.checked)}
                disabled={key === 'pump' && !value.tank.enabled}
                slotProps={{ input: { 'aria-label': `${labels[key]} einbauen` } }}
              />
            }
          />
          <TextField
            select
            label={`GPIO ${labels[key]}`}
            value={value[key].pin}
            onChange={(event) =>
              onChange({ ...value, [key]: { ...value[key], pin: Number(event.target.value) } })
            }
            disabled={!value[key].enabled}
            sx={{ maxWidth: { xs: 128, sm: 154 }, flexShrink: 0, ml: 'auto' }}
          >
            {(key === 'soil' || key === 'tank'
              ? boardPinPolicy[board].sensors
              : boardPinPolicy[board].outputs
            ).map((pin) => (
              <MenuItem key={pin} value={pin}>
                {pin}
              </MenuItem>
            ))}
          </TextField>
        </Stack>
      ))}
      <Typography variant="caption" color="text.secondary">
        Pumpe benötigt den Tanksensor. Pins müssen zum Board passen und dürfen sich nicht
        überschneiden.
      </Typography>
      <Accordion
        disableGutters
        elevation={0}
        sx={{ border: 1, borderColor: 'divider', borderRadius: 1, '&:before': { display: 'none' } }}
      >
        <AccordionSummary expandIcon={<ExpandMore />}>
          <Typography variant="body2">Kalibrierung & Schaltlogik</Typography>
        </AccordionSummary>
        <AccordionDetails>
          <Stack spacing={2.5}>
            <Alert severity="info">
              Startwerte sind Vorlagen. ADC-Werte und Förderleistung am eigenen Aufbau messen;
              Aktoren erst danach freigeben.
            </Alert>
            {value.soil.enabled && (
              <Box>
                <Typography variant="body2" fontWeight={600} mb={1.5}>
                  Bodenfeuchte · ADC 0–4095
                </Typography>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                  <TextField
                    label="Boden trocken (ADC)"
                    type="number"
                    value={value.soil.dryRaw}
                    onChange={(event) =>
                      onChange({
                        ...value,
                        soil: { ...value.soil, dryRaw: Number(event.target.value) },
                      })
                    }
                    slotProps={{ htmlInput: { min: 0, max: 4095, step: 1 } }}
                  />
                  <TextField
                    label="Boden nass (ADC)"
                    type="number"
                    value={value.soil.wetRaw}
                    onChange={(event) =>
                      onChange({
                        ...value,
                        soil: { ...value.soil, wetRaw: Number(event.target.value) },
                      })
                    }
                    slotProps={{ htmlInput: { min: 0, max: 4095, step: 1 } }}
                  />
                </Stack>
              </Box>
            )}
            {value.tank.enabled && (
              <Box>
                <Typography variant="body2" fontWeight={600} mb={1.5}>
                  Tank · ADC 0–4095
                </Typography>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                  <TextField
                    label="Tank leer (ADC)"
                    type="number"
                    value={value.tank.emptyRaw}
                    onChange={(event) =>
                      onChange({
                        ...value,
                        tank: { ...value.tank, emptyRaw: Number(event.target.value) },
                      })
                    }
                    slotProps={{ htmlInput: { min: 0, max: 4095, step: 1 } }}
                  />
                  <TextField
                    label="Tank voll (ADC)"
                    type="number"
                    value={value.tank.fullRaw}
                    onChange={(event) =>
                      onChange({
                        ...value,
                        tank: { ...value.tank, fullRaw: Number(event.target.value) },
                      })
                    }
                    slotProps={{ htmlInput: { min: 0, max: 4095, step: 1 } }}
                  />
                </Stack>
              </Box>
            )}
            {value.pump.enabled && (
              <Stack spacing={1}>
                <TextField
                  label="Förderleistung (ml/s)"
                  type="number"
                  value={value.pump.flowMlPerSecond}
                  onChange={(event) =>
                    onChange({
                      ...value,
                      pump: { ...value.pump, flowMlPerSecond: Number(event.target.value) },
                    })
                  }
                  slotProps={{ htmlInput: { min: 0.001, max: 100, step: 'any' } }}
                />
                <FormControlLabel
                  label="Pumpe aktiv bei HIGH"
                  control={
                    <Switch
                      checked={value.pump.activeHigh}
                      onChange={(event) =>
                        onChange({
                          ...value,
                          pump: { ...value.pump, activeHigh: event.target.checked },
                        })
                      }
                    />
                  }
                />
              </Stack>
            )}
            {value.light.enabled && (
              <Stack spacing={0.5}>
                <FormControlLabel
                  label="Licht aktiv bei HIGH"
                  control={
                    <Switch
                      checked={value.light.activeHigh}
                      onChange={(event) =>
                        onChange({
                          ...value,
                          light: { ...value.light, activeHigh: event.target.checked },
                        })
                      }
                    />
                  }
                />
                <Typography variant="caption" color="text.secondary">
                  PWM-Ausgang an geeignetem LED-Treiber; Verbraucher nicht direkt an GPIOs
                  anschließen.
                </Typography>
              </Stack>
            )}
          </Stack>
        </AccordionDetails>
      </Accordion>
    </Stack>
  );
}
