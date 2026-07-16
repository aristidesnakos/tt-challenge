import { useRoute, navigate } from './lib/router.ts';
import { useScope } from './lib/scope.tsx';
import { ScopeSwitcher } from './components/ScopeSwitcher.tsx';
import { Dashboard } from './views/Dashboard.tsx';
import { Documents } from './views/Documents.tsx';
import { Chat } from './views/Chat.tsx';
import { Profiler } from './views/Profiler.tsx';
import { Profiles } from './views/Profiles.tsx';
import { ProfileView } from './views/Profile.tsx';

const NAV = [
  { to: '/', label: 'Dashboard', match: 'dashboard' },
  { to: '/documents', label: 'Documents', match: 'documents' },
  { to: '/chat', label: 'Ask', match: 'chat' },
  { to: '/profiler', label: 'Profiler', match: 'profiler' },
  { to: '/profiles', label: 'Profiles', match: 'profiles' },
] as const;

export function App() {
  const route = useRoute();
  const { orgs, org, isFund, scope, setScope, error } = useScope();

  const active = route.name === 'profile' ? 'profiles' : route.name;

  return (
    <div className={`shell shell--${isFund ? 'fund' : 'portco'}`}>
      <header className="topbar">
        <div className="topbar__inner">
          <div className="brand">
            {/* The masthead names the world you are in. Not a dropdown value —
                the title of the surface itself. */}
            <span className="brand__mark" aria-hidden="true" />
            <span className="brand__text">
              <span className="brand__name">
                {isFund ? 'The Second Brain' : 'Portco Workspace'}
              </span>
              <span className="brand__scope">
                {org ? org.name : 'DAW Capital'}
                <span className="muted">
                  {isFund ? ' · fund + all portcos' : ' · this company only'}
                </span>
              </span>
            </span>
          </div>

          {orgs.length > 0 && <ScopeSwitcher orgs={orgs} value={scope} onChange={setScope} />}
        </div>

        <nav className="tabs" aria-label="Primary">
          <div className="tabs__inner">
            {NAV.map((n) => (
              <button
                key={n.to}
                type="button"
                className={`tab ${active === n.match ? 'is-active' : ''}`}
                aria-current={active === n.match ? 'page' : undefined}
                onClick={() => navigate(n.to)}
              >
                {n.label}
              </button>
            ))}
          </div>
        </nav>
      </header>

      {/* Isolation is the #1 gate: in portco scope the app says, on every screen,
          exactly what it can and cannot see. */}
      {!isFund && org && (
        <div className="isobar">
          <strong>Isolated to {org.name}.</strong>
          <span className="muted">
            {' '}
            Retrieval, chat and generation see this company's documents only — no other portco, no
            fund-level material.
          </span>
        </div>
      )}

      <main className="main">
        {error ? (
          <div className="page">
            <div className="state state--error is-offline">
              <p className="state__title">The API is not responding</p>
              <p className="muted">
                Scopes could not be loaded, so the app can't tell you what it can see — and it will
                not guess.
              </p>
              <p className="muted state__hint">
                Start the services and API: <code>make up</code> then <code>npm run dev</code>.
              </p>
            </div>
          </div>
        ) : (
          <>
            {route.name === 'dashboard' && <Dashboard />}
            {route.name === 'documents' && <Documents />}
            {route.name === 'chat' && <Chat />}
            {route.name === 'profiler' && <Profiler />}
            {route.name === 'profiles' && <Profiles />}
            {route.name === 'profile' && <ProfileView id={route.id} />}
          </>
        )}
      </main>
    </div>
  );
}
