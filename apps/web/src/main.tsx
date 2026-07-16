import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App.tsx';
import { ScopeProvider } from './lib/scope.tsx';
import './styles/tokens.css';
import './styles/components.css';
import './styles/views.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // The pipeline is the thing being watched; a stale doc list is a lie about
      // system state, so refetch on focus and don't cache aggressively.
      staleTime: 2_000,
      refetchOnWindowFocus: true,
      // A failed API call should surface, not spin. One retry covers a restart.
      retry: 1,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ScopeProvider>
        <App />
      </ScopeProvider>
    </QueryClientProvider>
  </StrictMode>,
);
