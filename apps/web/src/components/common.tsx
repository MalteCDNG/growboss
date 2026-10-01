'use client';

import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Stack,
  Typography,
} from '@mui/material';
import { Refresh } from '@mui/icons-material';
import type { NodeStatus } from '@/lib/types';

const statuses: Record<
  NodeStatus,
  { label: string; color: 'success' | 'error' | 'warning' | 'default' }
> = {
  ONLINE: { label: 'Online', color: 'success' },
  OFFLINE: { label: 'Offline', color: 'error' },
  DEGRADED: { label: 'Eingeschränkt', color: 'warning' },
  UNKNOWN: { label: 'Unbekannt', color: 'default' },
};
export function StatusChip({ status }: { status: NodeStatus }) {
  const config = statuses[status];
  return <Chip label={config.label} color={config.color} size="small" variant="outlined" />;
}
export function PageTitle({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <Stack
      direction={{ xs: 'column', sm: 'row' }}
      justifyContent="space-between"
      gap={2}
      alignItems={{ sm: 'center' }}
      sx={{ mb: 3.5 }}
    >
      <Box>
        <Typography variant="h4" component="h1">
          {title}
        </Typography>
        <Typography color="text.secondary" variant="body2" sx={{ mt: 1 }}>
          {description}
        </Typography>
      </Box>
      {action}
    </Stack>
  );
}
export function QueryState({
  loading,
  error,
  retry,
}: {
  loading: boolean;
  error?: Error | null;
  retry?: () => void;
}) {
  if (loading)
    return (
      <Stack alignItems="center" py={8}>
        <CircularProgress size={28} />
        <Typography color="text.secondary" sx={{ mt: 2 }}>
          Daten werden geladen…
        </Typography>
      </Stack>
    );
  if (error)
    return (
      <Alert
        severity="error"
        action={
          retry && (
            <Button color="inherit" startIcon={<Refresh />} onClick={retry}>
              Erneut laden
            </Button>
          )
        }
      >
        {error.message}
      </Alert>
    );
  return null;
}
export function Metric({
  label,
  value,
  description,
  icon,
}: {
  label: string;
  value: string | number;
  description?: string;
  icon?: React.ReactNode;
}) {
  return (
    <Card>
      <CardContent sx={{ p: 2.5 }}>
        <Stack direction="row" justifyContent="space-between" alignItems="center">
          <Typography variant="body2" color="text.secondary">
            {label}
          </Typography>
          <Box sx={{ color: 'primary.main' }}>{icon}</Box>
        </Stack>
        <Typography sx={{ mt: 1.5, fontSize: 29, fontWeight: 700, letterSpacing: '-.04em' }}>
          {value}
        </Typography>
        {description && (
          <Typography variant="caption" color="text.secondary">
            {description}
          </Typography>
        )}
      </CardContent>
    </Card>
  );
}
export function Empty({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <Card>
      <CardContent sx={{ textAlign: 'center', py: 6 }}>
        <Typography variant="h6">{title}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1, mb: 2 }}>
          {description}
        </Typography>
        {action}
      </CardContent>
    </Card>
  );
}
