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
  Typography,
} from '@mui/material';
import { Close, Menu, SpaOutlined } from '@mui/icons-material';
import { motion } from './motion';

const links = [
  { href: '/', label: 'Übersicht' },
  { href: '/plants', label: 'Pflanzen' },
  { href: '/nodes', label: 'Nodes' },
  { href: '/profiles', label: 'Profile' },
  { href: '/settings', label: 'Einstellungen' },
];

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const garden = path === '/';
  const selected = (href: string) => (href === '/' ? path === '/' : path.startsWith(href));

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: garden ? '#f6f8f4' : 'background.default' }}>
      <Box
        component="header"
        sx={{ borderBottom: 1, borderColor: 'divider', bgcolor: 'background.paper' }}
      >
        <Stack
          direction="row"
          alignItems="center"
          sx={{
            maxWidth: 1440,
            mx: 'auto',
            px: { xs: 2, sm: 3, md: 4, lg: 5 },
            minHeight: { xs: 64, md: 74 },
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
                  position: 'relative',
                  transition: `color 180ms ${motion.ease}`,
                  '&::after': {
                    content: '""',
                    position: 'absolute',
                    bottom: 0,
                    left: 0,
                    right: 0,
                    height: 2,
                    bgcolor: 'primary.main',
                    transform: selected(item.href) ? 'scaleX(1)' : 'scaleX(0)',
                    transformOrigin: 'center',
                    transition: `transform 300ms ${motion.ease}`,
                  },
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
          <IconButton
            aria-label="Navigation öffnen"
            onClick={() => setOpen(true)}
            sx={{ display: { md: 'none' }, color: 'text.primary', ml: 'auto' }}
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
          maxWidth: garden ? 1440 : 1320,
          mx: 'auto',
          px: { xs: 2, sm: 3, md: 4, lg: garden ? 7 : 5 },
          py: { xs: 3, md: garden ? 6 : 4 },
          minWidth: 0,
        }}
      >
        <Box key={path} className="gb-page-enter">
          {children}
        </Box>
      </Box>
    </Box>
  );
}
