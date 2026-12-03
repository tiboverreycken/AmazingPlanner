import { createContext, useCallback, useContext, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { GoogleAuth } from '../google/auth';
import type { PlannerService, ServiceState } from './service';

export type EditorTarget =
  | { type: 'task'; id?: string; draft?: Partial<{ title: string; fixedStart: Date }> }
  | { type: 'routine'; id?: string }
  | { type: 'session'; id: string }
  | null;

export interface Toast {
  id: number;
  text: string;
  kind: 'error' | 'success' | 'info';
}

interface Ctx {
  service: PlannerService;
  auth: GoogleAuth | null;
  demo: boolean;
  signOut: () => void;
  editor: EditorTarget;
  openEditor: (t: EditorTarget) => void;
  toasts: Toast[];
  toast: (text: string, kind?: Toast['kind']) => void;
  dismissToast: (id: number) => void;
  /** Ticks every minute so relative times / the "now" line update. */
  now: Date;
}

const PlannerContext = createContext<Ctx | null>(null);

export function PlannerProvider(props: {
  service: PlannerService;
  auth: GoogleAuth | null;
  demo: boolean;
  signOut: () => void;
  now: Date;
  children: ReactNode;
}) {
  const [editor, setEditor] = useState<EditorTarget>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const toast = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    const id = ++seq.current;
    setToasts((t) => [...t.slice(-3), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 8000 : 3500);
  }, []);
  const dismissToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const value = useMemo<Ctx>(
    () => ({ service: props.service, auth: props.auth, demo: props.demo, signOut: props.signOut, editor, openEditor: setEditor, toasts, toast, dismissToast, now: props.now }),
    [props.service, props.auth, props.demo, props.signOut, editor, toasts, toast, dismissToast, props.now],
  );
  return <PlannerContext.Provider value={value}>{props.children}</PlannerContext.Provider>;
}

export function useCtx(): Ctx {
  const c = useContext(PlannerContext);
  if (!c) throw new Error('PlannerProvider missing');
  return c;
}

export function usePlannerState(): ServiceState {
  const { service } = useCtx();
  return useSyncExternalStore(service.subscribe, service.getState, service.getState);
}

/**
 * Wrap a user action: refresh the Google token first if it is about to expire
 * (must happen synchronously inside the click for the popup to be allowed),
 * then run it and turn failures into toasts.
 */
export function useAction() {
  const { auth, toast, service } = useCtx();
  return useCallback(
    (fn: () => Promise<unknown>, success?: string): Promise<boolean> => {
      const refresh = auth && auth.expiresInMs() < 5 * 60_000 ? auth.signIn(false).catch(() => undefined) : Promise.resolve();
      return refresh
        .then(() => (service.getState().phase === 'auth' ? service.resume() : undefined))
        .then(fn)
        .then(() => {
          if (success) toast(success, 'success');
          return true;
        })
        .catch((e: unknown) => {
          toast(e instanceof Error ? e.message : String(e), 'error');
          return false;
        });
    },
    [auth, toast, service],
  );
}
