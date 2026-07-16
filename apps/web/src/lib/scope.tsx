import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api.ts';
import type { Org } from '../api.ts';

const FALLBACK_SCOPE = 'fund:daw';
const STORE_KEY = 'brain.scope';

interface ScopeValue {
  scope: string;
  setScope: (id: string) => void;
  orgs: Org[];
  org: Org | undefined;
  /** Fund scope = the Second Brain (fans out across portcos). Portco = one company. */
  isFund: boolean;
  orgName: (id: string) => string;
  loading: boolean;
  error: unknown;
}

const Ctx = createContext<ScopeValue | null>(null);

export function ScopeProvider({ children }: { children: ReactNode }) {
  const [scope, setScopeState] = useState<string>(
    () => localStorage.getItem(STORE_KEY) ?? FALLBACK_SCOPE,
  );

  const orgsQuery = useQuery({ queryKey: ['orgs'], queryFn: api.orgs, staleTime: 5 * 60_000 });
  const orgs = orgsQuery.data ?? [];

  // If a stored scope no longer exists (reset db, renamed org), fall back to the
  // fund rather than silently querying a scope that resolves to nothing.
  useEffect(() => {
    if (orgs.length && !orgs.some((o) => o.id === scope)) {
      const fund = orgs.find((o) => o.kind === 'fund') ?? orgs[0];
      setScopeState(fund.id);
    }
  }, [orgs, scope]);

  const value = useMemo<ScopeValue>(() => {
    const org = orgs.find((o) => o.id === scope);
    return {
      scope,
      setScope: (id: string) => {
        localStorage.setItem(STORE_KEY, id);
        setScopeState(id);
      },
      orgs,
      org,
      isFund: org?.kind !== 'portco',
      orgName: (id: string) => orgs.find((o) => o.id === id)?.name ?? id,
      loading: orgsQuery.isLoading,
      error: orgsQuery.error,
    };
  }, [orgs, scope, orgsQuery.isLoading, orgsQuery.error]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useScope(): ScopeValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useScope must be used inside <ScopeProvider>');
  return v;
}
