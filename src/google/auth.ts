/**
 * Google sign-in using Google Identity Services (token model).
 * Only an OAuth "Web application" Client ID is needed – no client secret, no server.
 */
import { AuthError } from './calendarApi';

export const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar';
const GIS_SRC = 'https://accounts.google.com/gsi/client';
const STORAGE_KEY = 'planner.googleToken';
const HINT_KEY = 'planner.googleUser';

interface TokenResponse {
  access_token?: string;
  expires_in?: number | string;
  error?: string;
  error_description?: string;
  scope?: string;
}

interface TokenClient {
  requestAccessToken(overrides?: { prompt?: string; login_hint?: string }): void;
}

interface GoogleOAuth2 {
  initTokenClient(config: {
    client_id: string;
    scope: string;
    callback: (r: TokenResponse) => void;
    error_callback?: (e: { type?: string; message?: string }) => void;
    prompt?: string;
  }): TokenClient;
  revoke(token: string, done?: () => void): void;
}

declare global {
  interface Window {
    google?: { accounts?: { oauth2?: GoogleOAuth2 } };
  }
}

let gisPromise: Promise<void> | null = null;

export function loadGis(): Promise<void> {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (gisPromise) return gisPromise;
  gisPromise = new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = GIS_SRC;
    s.async = true;
    s.defer = true;
    s.onload = () => resolve();
    s.onerror = () => {
      gisPromise = null;
      reject(new Error('Could not load Google sign-in. Check your internet connection or ad blocker.'));
    };
    document.head.appendChild(s);
  });
  return gisPromise;
}

interface StoredToken {
  token: string;
  expiresAt: number;
}

export class GoogleAuth {
  private client: TokenClient | null = null;
  private pending: { resolve: (t: string) => void; reject: (e: Error) => void } | null = null;
  private stored: StoredToken | null = null;

  constructor(private readonly clientId: string, private readonly scope = CALENDAR_SCOPE) {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) this.stored = JSON.parse(raw);
    } catch {
      this.stored = null;
    }
  }

  get userHint(): string | null {
    try {
      return localStorage.getItem(HINT_KEY);
    } catch {
      return null;
    }
  }

  set userHint(v: string | null) {
    try {
      if (v) localStorage.setItem(HINT_KEY, v);
      else localStorage.removeItem(HINT_KEY);
    } catch {
      /* ignore */
    }
  }

  /** A valid access token or null (with a safety margin of one minute). */
  currentToken(): string | null {
    if (this.stored && this.stored.expiresAt - 60_000 > Date.now()) return this.stored.token;
    return null;
  }

  expiresInMs(): number {
    return this.stored ? this.stored.expiresAt - Date.now() : 0;
  }

  /** For the API client: throws AuthError when the user needs to reconnect. */
  getToken = async (): Promise<string> => {
    const t = this.currentToken();
    if (t) return t;
    throw new AuthError();
  };

  async init(): Promise<void> {
    await loadGis();
    if (this.client) return;
    const oauth2 = window.google?.accounts?.oauth2;
    if (!oauth2) throw new Error('Google sign-in did not initialise.');
    this.client = oauth2.initTokenClient({
      client_id: this.clientId,
      scope: this.scope,
      callback: (r) => this.onToken(r),
      error_callback: (e) => {
        const p = this.pending;
        this.pending = null;
        p?.reject(new Error(e.type === 'popup_closed' ? 'Sign-in window was closed.' : e.message || 'Sign-in failed.'));
      },
    });
  }

  private onToken(r: TokenResponse) {
    const p = this.pending;
    this.pending = null;
    if (r.error || !r.access_token) {
      p?.reject(new Error(r.error_description || r.error || 'Sign-in failed.'));
      return;
    }
    if (r.scope && !r.scope.split(' ').includes(this.scope)) {
      p?.reject(new Error('Calendar access was not granted. Please allow access to Google Calendar.'));
      return;
    }
    this.stored = { token: r.access_token, expiresAt: Date.now() + Number(r.expires_in ?? 3599) * 1000 };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.stored));
    } catch {
      /* ignore */
    }
    p?.resolve(r.access_token);
  }

  /**
   * Opens Google's popup. Must be called from a click handler (popup blockers).
   * With a remembered account and prior consent it closes by itself.
   */
  signIn(interactive = true): Promise<string> {
    if (!this.client) return Promise.reject(new Error('Google sign-in is still loading – try again in a second.'));
    return new Promise<string>((resolve, reject) => {
      this.pending = { resolve, reject };
      const hint = this.userHint ?? undefined;
      this.client!.requestAccessToken({ prompt: interactive && !hint ? 'consent' : '', login_hint: hint });
    });
  }

  signOut() {
    const t = this.stored?.token;
    this.stored = null;
    this.userHint = null;
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
    if (t) window.google?.accounts?.oauth2?.revoke(t);
  }
}
