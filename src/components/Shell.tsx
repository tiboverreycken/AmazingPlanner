import { useEffect, useState } from 'react';
import { useAction, useCtx, usePlannerState } from '../state/context';
import { QuickAdd } from './QuickAdd';
import { WeekView } from './WeekView';
import { TasksView } from './TasksView';
import { MatrixView } from './MatrixView';
import { RoutinesView } from './RoutinesView';
import { SettingsView } from './SettingsView';
import { AnalyticsView } from './AnalyticsView';
import { ActivityPanel, IssuesPanel } from './Sidebar';
import { TaskEditor } from './TaskEditor';
import { RoutineEditor } from './RoutineEditor';
import { SessionDialog } from './SessionDialog';
import { formatHM, minutesOfDay } from '../lib/time';

type Tab = 'week' | 'tasks' | 'matrix' | 'routines' | 'analytics' | 'settings';
const TABS: { id: Tab; label: string }[] = [
  { id: 'week', label: 'Calendar' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'matrix', label: 'Urgent × Important' },
  { id: 'routines', label: 'Routines' },
  { id: 'analytics', label: 'Analytics' },
  { id: 'settings', label: 'Settings & labels' },
];

function useAutoSync() {
  const { service } = useCtx();
  const state = usePlannerState();
  const minutes = state.settings.autoSyncMinutes;
  useEffect(() => {
    const maybeSync = (minAgeMs: number) => {
      const s = service.getState();
      if (s.phase !== 'ready' || s.busy || document.visibilityState !== 'visible') return;
      if (s.lastSync && Date.now() - s.lastSync.getTime() < minAgeMs) return;
      void service.sync().catch(() => undefined);
    };
    const onFocus = () => maybeSync(60_000);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    const timer = minutes > 0 ? window.setInterval(() => maybeSync(minutes * 60_000 - 5_000), 30_000) : undefined;
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
      if (timer) window.clearInterval(timer);
    };
  }, [service, minutes]);
}

export function Shell() {
  const state = usePlannerState();
  const { service, auth, demo, signOut, editor, toasts, dismissToast } = useCtx();
  const run = useAction();
  const [tab, setTab] = useState<Tab>(() => (localStorage.getItem('planner.tab') as Tab) || 'week');
  useEffect(() => localStorage.setItem('planner.tab', tab), [tab]);
  useAutoSync();

  const attention = state.issues.filter((i) => i.kind !== 'soft-late').length;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden>
            ◧
          </span>
          <span>Planner</span>
          <span className="cal-badge" title="Google calendar used for planning">
            📅 {state.calendarName}
          </span>
          {demo && <span className="demo-badge">demo – nothing is sent to Google</span>}
        </div>
        <div className="top-actions">
          <span className="sync-state" aria-live="polite">
            {state.busy ? (
              <>
                <span className="spinner" /> planning…
              </>
            ) : state.lastSync ? (
              `synced ${formatHM(minutesOfDay(state.lastSync))}`
            ) : (
              ''
            )}
          </span>
          <button type="button" className="btn ghost" onClick={() => run(() => service.sync(), 'Re-planned')} disabled={state.busy}>
            ↻ Re-plan
          </button>
          <span className="user">{state.user}</span>
          <button type="button" className="btn ghost" onClick={signOut}>
            {demo ? 'Leave demo' : 'Sign out'}
          </button>
        </div>
      </header>

      {state.phase === 'auth' && (
        <div className="banner warn" role="alert">
          Your Google session expired.
          <button type="button" className="btn small primary" onClick={() => auth && auth.signIn(false).then(() => service.resume()).catch(() => undefined)}>
            Reconnect
          </button>
        </div>
      )}
      {state.error && state.phase !== 'auth' && (
        <div className="banner error" role="alert">
          {state.error}
          <button type="button" className="btn small" onClick={() => service.clearError()}>
            Dismiss
          </button>
        </div>
      )}

      <QuickAdd />

      <div className="layout">
        <main>
          <nav className="tabs" role="tablist">
            {TABS.map((t) => (
              <button type="button" role="tab" aria-selected={tab === t.id} key={t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)}>
                {t.label}
                {t.id === 'tasks' && <span className="count">{state.model.tasks.filter((x) => x.meta.status === 'open').length}</span>}
                {t.id === 'routines' && state.model.routines.length > 0 && <span className="count">{state.model.routines.length}</span>}
              </button>
            ))}
          </nav>
          <div className="tab-body">
            {tab === 'week' && <WeekView />}
            {tab === 'tasks' && <TasksView />}
            {tab === 'matrix' && <MatrixView />}
            {tab === 'routines' && <RoutinesView />}
            {tab === 'analytics' && <AnalyticsView />}
            {tab === 'settings' && <SettingsView />}
          </div>
        </main>
        <aside className="sidebar" aria-label={`Sidebar, ${attention} items need attention`}>
          <IssuesPanel />
          <ActivityPanel />
        </aside>
      </div>

      {editor?.type === 'task' && <TaskEditor key={editor.id ?? 'new'} id={editor.id} draft={editor.draft} />}
      {editor?.type === 'routine' && <RoutineEditor key={editor.id ?? 'new'} id={editor.id} />}
      {editor?.type === 'session' && <SessionDialog key={editor.id} id={editor.id} />}

      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
            <span>{t.text}</span>
            <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
              ✕
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
