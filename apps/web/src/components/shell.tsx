'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Box,
  ButtonBase,
  Drawer,
  IconButton,
  List,
  ListItemButton,
  ListItemText,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import { Circle, Close, Menu, SpaOutlined } from '@mui/icons-material';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { Health } from '@/lib/types';

const links = [
  { href: '/', label: 'Übersicht' },
  { href: '/plants', label: 'Pflanzen' },
  { href: '/nodes', label: 'Nodes' },
  { href: '/settings', label: 'Einstellungen' },
];

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const health = useQuery({ queryKey: ['health'], queryFn: () => api<Health>('/health') });
  const connected =
    health.data?.status === 'ok' &&
    health.data.database === 'up' &&
    health.data.mqtt === 'connected';
  const status = health.isError
    ? 'Offline'
    : connected
      ? 'Verbunden'
      : health.isPending
        ? 'Verbinden'
        : 'Prüfen';
  const selected = (href: string) => (href === '/' ? path === '/' : path.startsWith(href));

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
      <Box
        component="header"
        sx={{ borderBottom: 1, borderColor: 'divider', bgcolor: 'background.paper' }}
      >
        <Stack
          direction="row"
          alignItems="center"
          sx={{
            maxWidth: 1320,
            mx: 'auto',
            px: { xs: 2, sm: 3, md: 4, lg: 5 },
            minHeight: { xs: 64, md: 68 },
            gap: { xs: 1, md: 4, lg: 6 },
          }}
        >
          <ButtonBase
            component={Link}
            href="/"
            aria-label="Growboss · Übersicht"
            sx={{
              minHeight: 44,
              flexShrink: 0,
              color: 'primary.main',
              borderRadius: 1,
              gap: 0.75,
              '&.Mui-focusVisible': {
                outline: '2px solid',
                outlineColor: 'primary.main',
                outlineOffset: 4,
              },
            }}
          >
            <SpaOutlined sx={{ fontSize: 24 }} />
            <Typography
              component="span"
              sx={{
                fontSize: 22,
                fontWeight: 700,
                letterSpacing: '-.04em',
                lineHeight: 1,
              }}
            >
              growboss
            </Typography>
          </ButtonBase>
          <Box
            component="nav"
            aria-label="Hauptnavigation"
            sx={{
              display: { xs: 'none', md: 'flex' },
              alignSelf: 'stretch',
              gap: { md: 1.5, lg: 2 },
            }}
          >
            {links.map((item) => (
              <ButtonBase
                key={item.href}
                component={Link}
                href={item.href}
                aria-current={selected(item.href) ? 'page' : undefined}
                sx={{
                  px: { md: 1.25, lg: 1.5 },
                  minHeight: 44,
                  fontSize: 14,
                  whiteSpace: 'nowrap',
                  fontWeight: selected(item.href) ? 600 : 400,
                  color: selected(item.href) ? 'primary.main' : 'text.secondary',
                  borderBottom: 2,
                  borderColor: selected(item.href) ? 'primary.main' : 'transparent',
                  '&:hover': { color: 'primary.main' },
                  '&.Mui-focusVisible': {
                    outline: '2px solid',
                    outlineColor: 'primary.main',
                    outlineOffset: -5,
                  },
                }}
              >
                {item.label}
              </ButtonBase>
            ))}
          </Box>
          <Tooltip
            title={
              health.isError
                ? health.error.message
                : connected
                  ? 'Controller und MQTT verbunden'
                  : 'Controller-Verbindung prüfen'
            }
          >
            <Stack
              direction="row"
              spacing={0.75}
              alignItems="center"
              role="status"
              aria-label={status}
              sx={{ ml: 'auto', flexShrink: 0, color: 'text.secondary' }}
            >
              <Circle
                aria-hidden
                sx={{
                  fontSize: 8,
                  color: connected
                    ? 'success.main'
                    : health.isError
                      ? 'error.main'
                      : 'warning.main',
                }}
              />
              <Typography
                component="span"
                sx={{
                  fontSize: 13,
                  ...(connected ? { '@media (max-width: 359px)': { display: 'none' } } : {}),
                }}
              >
                {status}
              </Typography>
            </Stack>
          </Tooltip>
          <IconButton
            aria-label="Navigation öffnen"
            onClick={() => setOpen(true)}
            sx={{ display: { md: 'none' }, color: 'text.primary', ml: { xs: 0, sm: 1 } }}
          >
            <Menu />
          </IconButton>
        </Stack>
      </Box>
      <Drawer
        anchor="right"
        open={open}
        onClose={() => setOpen(false)}
        sx={{ '& .MuiDrawer-paper': { width: 'min(300px, 100vw)' } }}
      >
        <Stack direction="row" justifyContent="space-between" alignItems="center" px={2} py={1.5}>
          <Typography fontWeight={700}>growboss</Typography>
          <IconButton aria-label="Navigation schließen" onClick={() => setOpen(false)}>
            <Close />
          </IconButton>
        </Stack>
        <List component="nav" aria-label="Mobile Navigation" sx={{ px: 1 }}>
          {links.map((item) => (
            <ListItemButton
              key={item.href}
              component={Link}
              href={item.href}
              selected={selected(item.href)}
              aria-current={selected(item.href) ? 'page' : undefined}
              onClick={() => setOpen(false)}
              sx={{
                minHeight: 48,
                borderRadius: 1,
                '&.Mui-selected': { color: 'primary.main', bgcolor: 'action.selected' },
              }}
            >
              <ListItemText primary={item.label} />
            </ListItemButton>
          ))}
        </List>
      </Drawer>
      <Box
        component="main"
        sx={{
          width: '100%',
          maxWidth: 1320,
          mx: 'auto',
          px: { xs: 2, sm: 3, md: 4, lg: 5 },
          py: { xs: 3, md: 4 },
          minWidth: 0,
        }}
      >
        {children}
      </Box>
    </Box>
  );
}
