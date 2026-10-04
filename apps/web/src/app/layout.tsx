import type { Metadata } from 'next';
import { Providers } from '@/components/providers';
import { Shell } from '@/components/shell';
import { OnboardingGate } from '@/components/onboarding-gate';
import './motion.css';

export const metadata: Metadata = {
  title: 'Growboss · Gartensteuerung',
  description:
    'Pflanzen überwachen, sicher bewässern und Licht planen. Dein lokaler Growboss-Controller.',
};
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="de">
      <body>
        <Providers>
          <Shell>
            <OnboardingGate>{children}</OnboardingGate>
          </Shell>
        </Providers>
      </body>
    </html>
  );
}
