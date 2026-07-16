import { useEffect, useState } from 'react';

/**
 * Hash routing, hand-rolled. The app has four surfaces and no router dependency
 * is installed; adding one to resolve four paths would be ceremony.
 */
export type Route =
  | { name: 'dashboard' }
  | { name: 'documents' }
  | { name: 'chat' }
  | { name: 'profiler' }
  | { name: 'profiles' }
  | { name: 'profile'; id: string };

export function parseHash(hash: string): Route {
  const path = hash.replace(/^#\/?/, '').split('?')[0];
  const [head, id] = path.split('/');
  switch (head) {
    case 'documents':
      return { name: 'documents' };
    case 'chat':
      return { name: 'chat' };
    case 'profiler':
      return { name: 'profiler' };
    case 'profiles':
      return id ? { name: 'profile', id: decodeURIComponent(id) } : { name: 'profiles' };
    default:
      return { name: 'dashboard' };
  }
}

export function navigate(to: string) {
  window.location.hash = to.startsWith('#') ? to : `#${to}`;
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));
  useEffect(() => {
    const onChange = () => {
      setRoute(parseHash(window.location.hash));
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}
