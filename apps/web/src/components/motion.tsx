'use client';

import { useEffect, useRef } from 'react';
import { Box } from '@mui/material';

export const motion = {
  ease: 'cubic-bezier(0.22, 1, 0.36, 1)',
  duration: 420,
  stagger: (index: number) => `${Math.min(index, 6) * 45}ms`,
};

/** Keep step changes in normal document flow while easing the panel's height. */
export function AnimatedPanel({
  children,
  transitionKey,
  direction,
}: {
  children: React.ReactNode;
  transitionKey: string | number;
  direction: 'forward' | 'back';
}) {
  const container = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const outer = container.current;
    const inner = content.current;
    if (!outer || !inner || typeof ResizeObserver === 'undefined' || !outer.animate) return;
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    let previousHeight = inner.getBoundingClientRect().height;
    let animation: Animation | undefined;
    const stop = () => animation?.cancel();
    const observer = new ResizeObserver(() => {
      const height = inner.getBoundingClientRect().height;
      const from =
        animation?.playState === 'running' ? outer.getBoundingClientRect().height : previousHeight;
      stop();
      if (!preference.matches && previousHeight > 0 && Math.abs(height - from) > 1) {
        animation = outer.animate(
          [
            { height: `${from}px`, overflow: 'hidden' },
            { height: `${height}px`, overflow: 'hidden' },
          ],
          { duration: motion.duration, easing: motion.ease },
        );
      }
      previousHeight = height;
    });
    observer.observe(inner);
    preference.addEventListener('change', stop);
    return () => {
      observer.disconnect();
      preference.removeEventListener('change', stop);
      stop();
    };
  }, []);

  return (
    <Box ref={container}>
      <Box ref={content}>
        <Box key={transitionKey} className={`gb-step-${direction}`}>
          {children}
        </Box>
      </Box>
    </Box>
  );
}
