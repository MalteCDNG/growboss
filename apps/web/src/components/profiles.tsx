'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Add, EditOutlined } from '@mui/icons-material';
import { Box, Button, Card, CardContent, Stack, Typography } from '@mui/material';
import { api } from '@/lib/api';
import type { Settings } from '@/lib/types';
import { Empty, PageTitle, QueryState } from './common';
import { ProfileEditor } from './profile-editor';
import { ProfileDelete } from './profile-delete';
import { motion } from './motion';
import type { Profile } from '@growboss/contracts';

export function Profiles() {
  const [creatingProfile, setCreatingProfile] = useState(false);
  const [editingProfile, setEditingProfile] = useState<Profile | null>(null);
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings') });
  return (
    <>
      <PageTitle
        title="Pflanzenprofile"
        action={
          <Button
            startIcon={<Add />}
            variant="contained"
            disabled={!settings.data}
            onClick={() => setCreatingProfile(true)}
          >
            Profil anlegen
          </Button>
        }
      />
      <QueryState
        loading={settings.isPending}
        error={settings.error}
        retry={() => {
          void settings.refetch();
        }}
      />
      {settings.data && (
        <>
          {creatingProfile && (
            <ProfileEditor
              profiles={settings.data.profiles}
              onClose={() => setCreatingProfile(false)}
            />
          )}
          {editingProfile && (
            <ProfileEditor
              profiles={settings.data.profiles}
              profile={editingProfile}
              onClose={() => setEditingProfile(null)}
            />
          )}
          {settings.data.profiles.length === 0 && (
            <Empty
              title="Noch keine Pflanzenprofile"
              description="Lege ein Profil mit passenden Feuchtezielen und Bewässerungsgrenzen an."
            />
          )}
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 2 }}>
            {settings.data.profiles.map((profile, index) => (
              <Card
                key={profile.key}
                className="gb-reveal"
                style={{ animationDelay: motion.stagger(index) }}
              >
                <CardContent sx={{ p: 3 }}>
                  <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}>
                    <Typography variant="h6">{profile.name}</Typography>
                    <ProfileDelete profile={profile} />
                  </Stack>
                  <Typography variant="caption" color="text.secondary">
                    {profile.key}
                  </Typography>
                  <Stack gap={1} mt={2}>
                    <Typography variant="body2">
                      Bodenfeuchte: {profile.irrigation.moisture.targetMin}–
                      {profile.irrigation.moisture.targetMax} %
                    </Typography>
                    <Typography variant="body2">
                      Maximal {profile.irrigation.limits.maxPerCycleMl} ml pro Vorgang
                    </Typography>
                    <Typography variant="body2">
                      Mindestens {profile.irrigation.limits.minimumIntervalMinutes} Minuten Pause
                    </Typography>
                    <Typography variant="body2">
                      Tageslimit: {profile.irrigation.limits.maxPerDayMl} ml
                    </Typography>
                  </Stack>
                  <Button
                    startIcon={<EditOutlined />}
                    onClick={() => setEditingProfile(profile)}
                    aria-label={`Profil ${profile.name} bearbeiten`}
                    sx={{ mt: 2 }}
                  >
                    Bearbeiten
                  </Button>
                </CardContent>
              </Card>
            ))}
          </Box>
        </>
      )}
    </>
  );
}
