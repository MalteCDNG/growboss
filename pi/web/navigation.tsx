import { forwardRef, useSyncExternalStore, type ComponentPropsWithoutRef } from 'react';

// Material UI only needs its App Router cache for server-side rendering.
export { Fragment as AppRouterCacheProvider } from 'react';

function subscribe(notify: () => void) {
  window.addEventListener('popstate', notify);
  return () => window.removeEventListener('popstate', notify);
}

export function usePathname() {
  return useSyncExternalStore(subscribe, () => location.pathname.replace(/\/+$/, '') || '/');
}

function navigate(href: string, replace: boolean) {
  history[replace ? 'replaceState' : 'pushState'](null, '', href);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo(0, 0);
}

const router = {
  push: (href: string) => navigate(href, false),
  replace: (href: string) => navigate(href, true),
};

export function useRouter() {
  return router;
}

export default forwardRef<HTMLAnchorElement, ComponentPropsWithoutRef<'a'>>(function Link(
  { onClick, ...props }, ref,
) {
  return (
    <a
      {...props}
      ref={ref}
      onClick={(event) => {
        onClick?.(event);
        const link = event.currentTarget;
        if (
          event.defaultPrevented || event.button !== 0 ||
          event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
          link.target || link.hasAttribute('download') || link.origin !== location.origin
        ) return;
        event.preventDefault();
        router.push(link.href);
      }}
    />
  );
});
