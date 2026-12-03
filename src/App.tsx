import { useCallback, useEffect, useRef, useState } from 'react';
import { config, hasClientId } from './config';
import { GoogleAuth } from './google/auth';
import { HttpCalendarApi, isAuthError } from './google/calendarApi';
import { createDemoService } from './demo';
import { PlannerProvider } from './state/context';
import { PlannerService } from './state/service';
import { Shell } from './components/Shell';

interface Session {
  service: PlannerService;
  auth: GoogleAuth | null;
  demo: boolean;
}

const MODE_KEY = 'planner.mode';

function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(t);
  }, []);
  return now;
}

export interface AppProps {
  /** Inject a ready-made service (tests). */
  service?: PlannerService;
  demo?: boolean;
}

export default function App(props: AppProps) {
  const [session, setSession] = useState<Session | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState('');
  const [gisReady, setGisReady] = useState(false);
  const authRef = useRef<GoogleAuth | null>(hasClientId() ? new GoogleAuth(config.clientId) : null);
  const now = useNow();

  const startWith = useCallback(async (service: PlannerService, auth: GoogleAuth | null, demo: boolean, after?: () => Promise<void>) => {
    await service.init();
    if (after) await after();
    setSession({ service, auth, demo });
  }, []);

  const startDemo = useCallback(async () => {
    setConnecting(true);
    setError('');
    try {
      const { service, seed } = createDemoService(config.calendarName);
      await startWith(service, null, true, seed);
      localStorage.setItem(MODE_KEY, 'demo');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setConnecting(false);
    }
  }, [startWith]);

  /** Must be called directly from a click handler when a popup may be needed. */
  const connectGoogle = useCallback(
    (interactive: boolean) => {
      const auth = authRef.current;
      if (!auth) return;
      setConnecting(true);
      setError('');
      const token = auth.currentToken() ? Promise.resolve() : interactive ? auth.signIn(true) : Promise.reject(new Error(''));
      token
        .then(async () => {
          const api = new HttpCalendarApi({ getToken: auth.getToken });
          const service = new PlannerService({ api, calendarName: config.calendarName });
          await startWith(service, auth, false);
          auth.userHint = service.getState().user;
          localStorage.setItem(MODE_KEY, 'google');
        })
        .catch((e: unknown) => {
          if (isAuthError(e)) setError('Your Google session expired – please connect again.');
          else if (e instanceof Error && e.message) setError(e.message);
        })
        .finally(() => setConnecting(false));
    },
    [startWith],
  );

  // StrictMode runs effects twice in development: boot exactly once, otherwise two
  // services could race to create the Planning calendar.
  const booted = useRef(false);
  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    if (props.service) {
      void startWith(props.service, null, props.demo ?? false).catch((e) => setError((e as Error).message));
      return;
    }
    const auth = authRef.current;
    if (auth) {
      auth
        .init()
        .then(() => setGisReady(true))
        .catch((e) => setError((e as Error).message));
    }
    const mode = localStorage.getItem(MODE_KEY);
    if (mode === 'demo') void startDemo();
    else if (mode === 'google' && auth?.currentToken()) connectGoogle(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const signOut = useCallback(() => {
    if (session?.auth) session.auth.signOut();
    localStorage.removeItem(MODE_KEY);
    setSession(null);
  }, [session]);

  if (session) {
    return (
      <PlannerProvider service={session.service} auth={session.auth} demo={session.demo} signOut={signOut} now={now}>
        <Shell />
      </PlannerProvider>
    );
  }

  const hint = authRef.current?.userHint;
  return (
    <div className="login">
      <div className="login-card">
        <div className="login-brand">
          <span className="logo" aria-hidden>
            ◧
          </span>
          <h1>Planner</h1>
        </div>
        <p className="tagline">
          Add tasks with deadlines and priorities, set up routines, and let Planner fit everything into your Google Calendar – as early as possible, most important first.
        </p>
        {props.service ? (
          <p className="muted">{error || 'Loading…'}</p>
        ) : hasClientId() ? (
          <>
            <button type="button" className="btn primary big" disabled={connecting || !gisReady} onClick={() => connectGoogle(true)}>
              {connecting ? 'Connecting…' : hint ? `Continue as ${hint}` : 'Connect Google Calendar'}
            </button>
            <p className="muted small">
              Uses the calendar “{config.calendarName}” in your Google account (created if it doesn't exist). Everything is stored in Google Calendar – there is no other server.
            </p>
          </>
        ) : (
          <div className="setup">
            <h2>One-time setup</h2>
            <ol>
              <li>
                Open <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud Console</a> and create a project.
              </li>
              <li>
                Enable the <a href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com" target="_blank" rel="noreferrer">Google Calendar API</a>.
              </li>
              <li>
                Configure the <a href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noreferrer">OAuth consent screen</a> (External, add yourself as a test user).
              </li>
              <li>
                Create an <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer">OAuth client ID</a> of type <em>Web application</em> with authorized JavaScript origin{' '}
                <code>{window.location.origin}</code>.
              </li>
              <li>
                Copy <code>.env.example</code> to <code>.env</code>, paste the client ID into <code>VITE_GOOGLE_CLIENT_ID</code> and restart <code>npm run dev</code>.
              </li>
            </ol>
          </div>
        )}
        {error && !props.service && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
        {!props.service && (
          <div className="demo-links">
            <button type="button" className="btn ghost" disabled={connecting} onClick={() => void startDemo()}>
              Try the demo (no Google account needed)
            </button>
            {localStorage.getItem('planner.demoCalendar') && (
              <button
                type="button"
                className="link-btn small"
                onClick={() => {
                  createDemoService(config.calendarName).reset();
                  setError('');
                  window.location.reload();
                }}
              >
                reset demo data
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
