import { createRoot } from 'react-dom/client';
import { Providers } from '@/components/providers';
import { Shell } from '@/components/shell';
import { OnboardingGate } from '@/components/onboarding-gate';
import Dashboard from '@/app/page';
import Plants from '@/app/plants/page';
import Nodes from '@/app/nodes/page';
import Onboarding from '@/app/onboarding/page';
import Profiles from '@/app/profiles/page';
import Settings from '@/app/settings/page';
import { PlantDetail } from '@/components/plant-detail';
import { usePathname } from './navigation';
import '@/app/motion.css';

const pages = new Map([
  ['/', Dashboard],
  ['/plants', Plants],
  ['/nodes', Nodes],
  ['/profiles', Profiles],
  ['/settings', Settings],
  ['/onboarding', Onboarding],
]);

function Page() {
  const path = usePathname();
  const View = pages.get(path);
  if (View) return <View />;
  const detail = /^\/plants\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.exec(path);
  if (detail) return <PlantDetail id={detail[1]} />;
  return <h1>Seite nicht gefunden</h1>;
}

createRoot(document.getElementById('root')!).render(
  <Providers>
    <Shell>
      <OnboardingGate>
        <Page />
      </OnboardingGate>
    </Shell>
  </Providers>,
);
