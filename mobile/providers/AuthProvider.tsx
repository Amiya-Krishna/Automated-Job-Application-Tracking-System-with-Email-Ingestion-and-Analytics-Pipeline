import AsyncStorage from '@react-native-async-storage/async-storage';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import * as authService from '@/services/auth';
import { getCapabilities } from '@/services/capabilities';
import { logger } from '@/services/logger';
import { setMonitoringUser } from '@/services/monitoring';
import { clearQueryCache, restoreQueryCache, startQueryPersistence, stopQueryPersistence } from '@/services/queryPersistence';
import { unregisterPushDevice, forgetLocalPushToken, registerForPushIfPermitted, watchPushTokenChanges } from '@/services/push';
import { ensureFreshAccessToken } from '@/services/session';
import { onUnauthorized, type UnauthorizedReason } from '@/services/sessionEvents';
import { clearSession, getCachedUser, getRefreshToken, getToken, hydrateSession, setCachedUser, setSession } from '@/services/tokenStore';
import { ACCOUNT_BLOCKED_MESSAGE, ACCOUNT_DELETED_MESSAGE, ApiError } from '@/types/api';
import type { AuthUser, LoginRequest, RegisterRequest } from '@/types/auth';
import { buildFallbackCapabilities, type Capabilities, type CapabilityFeatures } from '@/types/capabilities';

type AuthStatus = 'hydrating' | 'authenticated' | 'unauthenticated';

export interface AuthContextValue {
  status: AuthStatus;
  /** True only when the server-verified role of the signed-in account is 'admin'. UI convenience; every admin API re-checks on the server. */
  isAdmin: boolean;
  /** Backend capability contract for the signed-in role (falls back safely on transient network failures). */
  capabilities: Capabilities;
  can: (feature: keyof CapabilityFeatures) => boolean;
  /** Signed-in user. Restored from the device on cold start (works offline), then confirmed via GET /auth/me. */
  user: AuthUser | null;
  /** Set when the session was ended by the server (expired/revoked); the login screen can explain it. */
  sessionNotice: string | null;
  clearSessionNotice: () => void;
  login: (credentials: LoginRequest) => Promise<void>;
  register: (payload: RegisterRequest) => Promise<{ message: string }>;
  logout: () => Promise<void>;
  logoutEverywhere: () => Promise<number>;
  changePassword: (input: { currentPassword: string; newPassword: string }) => Promise<string>;
  /** Permanently deletes the account (server-side), wipes local data and signs out with a confirmation notice. */
  deleteAccount: (password: string) => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

const REVALIDATE_AFTER_MS = 5 * 60 * 1000;

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<AuthStatus>('hydrating');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [capabilities, setCapabilities] = useState<Capabilities>(() => buildFallbackCapabilities(null));
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const lastValidatedRef = useRef(0);
  const endingRef = useRef(false);
  const activeUserIdRef = useRef<number | null>(null);

  const syncCapabilities = useCallback(async (expectedRole?: string | null, expectedUserId?: number | null) => {
    setCapabilities(buildFallbackCapabilities(expectedRole));
    try {
      const serverCaps = await getCapabilities();
      if (expectedUserId == null || activeUserIdRef.current === expectedUserId) {
        setCapabilities(serverCaps);
      }
    } catch {
      // Transient failures keep safe role-based fallback capabilities instead of hiding features.
    }
  }, []);

  /** Wipes everything that belongs to the signed-in user. */
  const wipeLocalUserData = useCallback(async () => {
    stopQueryPersistence();
    queryClient.clear();
    await clearQueryCache();
    await forgetLocalPushToken();
    await AsyncStorage.removeItem('@tracktrail/saved_jobs').catch(() => {});
    setMonitoringUser(null);
  }, [queryClient]);

  const beginAuthenticated = useCallback(
    (u: AuthUser | null) => {
      activeUserIdRef.current = u?.id ?? null;
      setUser(u);
      setCapabilities(buildFallbackCapabilities(u?.role));
      setStatus('authenticated');
      if (u) {
        setMonitoringUser(u.id);
        startQueryPersistence(queryClient, u.id);
        void syncCapabilities(u.role, u.id);
      }
    },
    [queryClient, syncCapabilities],
  );

  /** Ends the local session after the server said it is over. Idempotent while a wipe is running. */
  const endSession = useCallback(
    (reason?: UnauthorizedReason) => {
      if (endingRef.current) return;
      endingRef.current = true;
      activeUserIdRef.current = null;
      setUser(null);
      setCapabilities(buildFallbackCapabilities(null));
      setStatus('unauthenticated');
      setSessionNotice(reason === 'blocked' ? ACCOUNT_BLOCKED_MESSAGE : 'Your session has expired. Please sign in again.');
      void wipeLocalUserData().finally(() => {
        endingRef.current = false;
      });
    },
    [wipeLocalUserData],
  );

  // Confirms the session with GET /auth/me. Errors other than "session over"
  // (offline, 5xx) keep the user signed in; a real 401 is handled by services/api.ts
  // (which refreshes, or ends the session via emitUnauthorized).
  const validate = useCallback(async () => {
    try {
      const me = await authService.fetchMe();
      lastValidatedRef.current = Date.now();
      // Keep the server-verified role: dropping it here used to hide admin UI after every restart.
      const next = { id: me.id, name: me.name, email: me.email, role: me.role === 'admin' ? ('admin' as const) : ('user' as const) };
      activeUserIdRef.current = next.id;
      setUser(next);
      void setCachedUser(next);
      setMonitoringUser(me.id);
      void syncCapabilities(next.role, next.id);
    } catch (err) {
      // services/api.ts already cleared the tokens; make sure the UI follows even if the event was missed.
      if (err instanceof ApiError && err.apiCode === 'account_blocked') {
        endSession('blocked');
      } else if (err instanceof ApiError && err.status === 401) {
        endSession();
      }
      // Everything else (offline / transient failures) is intentionally silent and must not affect the session.
    }
  }, [endSession]);

  // ---- Startup: hydrate from SecureStore, restore cached reads, then validate ----
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { hasSession } = await hydrateSession();
      if (cancelled) return;
      if (!hasSession) {
        setStatus('unauthenticated');
        return;
      }
      const cached = getCachedUser();
      await restoreQueryCache(queryClient, cached?.id ?? null);
      if (cancelled) return;
      beginAuthenticated(cached);
      void validate();
    })();
    return () => {
      cancelled = true;
    };
  }, [queryClient, beginAuthenticated, validate]);

  // ---- Server ended the session (refresh rejected / legacy token expired) ----
  useEffect(() => {
    return onUnauthorized((reason) => endSession(reason));
  }, [endSession]);

  // ---- Foreground recovery: refresh a stale token and re-confirm the session ----
  useEffect(() => {
    if (status !== 'authenticated') return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      void (async () => {
        if (getRefreshToken()) await ensureFreshAccessToken(60_000);
        if (getToken() && Date.now() - lastValidatedRef.current > REVALIDATE_AFTER_MS) await validate();
      })();
    });
    return () => sub.remove();
  }, [status, validate]);

  // ---- Push: keep this device registered while signed in (never prompts) ----
  useEffect(() => {
    if (status !== 'authenticated') return;
    void registerForPushIfPermitted();
    return watchPushTokenChanges();
  }, [status]);

  const login = useCallback(
    async (credentials: LoginRequest) => {
      const res = await authService.login(credentials);
      // Defence in depth: the server already refuses admin sign-in for non-admins (403), but never
      // start an admin-door session unless the verified role in the response says admin.
      if (credentials.role === 'admin' && res.user?.role !== 'admin') {
        throw new ApiError('This account does not have administrator access.', 403, false, null, 'admin_required');
      }
      await setSession({ accessToken: res.accessToken ?? res.token, refreshToken: res.refreshToken ?? null, accessTokenExpiresAt: res.accessTokenExpiresAt ?? null }, res.user);
      lastValidatedRef.current = Date.now();
      setSessionNotice(null);
      beginAuthenticated(res.user);
    },
    [beginAuthenticated],
  );

  const register = useCallback((payload: RegisterRequest) => authService.register(payload), []);

  const logout = useCallback(async () => {
    const refresh = getRefreshToken();
    // Best effort, bounded: never let a slow/offline server trap the user in the app.
    await Promise.race([
      (async () => {
        await unregisterPushDevice();
        if (refresh) await authService.logoutRemote(refresh);
      })().catch((e) => logger.warn('remote sign-out failed', e)),
      new Promise((r) => setTimeout(r, 4000)),
    ]);
    await clearSession();
    activeUserIdRef.current = null;
    setUser(null);
    setCapabilities(buildFallbackCapabilities(null));
    setStatus('unauthenticated');
    setSessionNotice(null);
    await wipeLocalUserData();
  }, [wipeLocalUserData]);

  const logoutEverywhere = useCallback(async () => {
    await unregisterPushDevice().catch(() => {});
    const res = await authService.logoutAll();
    await clearSession();
    activeUserIdRef.current = null;
    setUser(null);
    setCapabilities(buildFallbackCapabilities(null));
    setStatus('unauthenticated');
    setSessionNotice('Signed out from all devices.');
    await wipeLocalUserData();
    return res.revoked;
  }, [wipeLocalUserData]);

  const changePassword = useCallback(
    async (input: { currentPassword: string; newPassword: string }) => {
      const res = await authService.changePassword(input);
      const nextToken = res.accessToken ?? res.token;
      if (nextToken) {
        await setSession({ accessToken: nextToken, refreshToken: getRefreshToken() });
      }
      return res.message;
    },
    [],
  );

  const deleteAccount = useCallback(
    async (password: string) => {
      await authService.deleteAccount(password); // throws on wrong password / last admin / offline
      await clearSession(); // secure-store tokens + cached user
      activeUserIdRef.current = null;
      setSessionNotice(ACCOUNT_DELETED_MESSAGE); // the login screen confirms the deletion
      setUser(null);
      setCapabilities(buildFallbackCapabilities(null));
      setStatus('unauthenticated');
      await wipeLocalUserData(); // query cache (memory + persisted), push token, monitoring user
    },
    [wipeLocalUserData],
  );

  const can = useCallback(
    (feature: keyof CapabilityFeatures) => Boolean(capabilities.features[feature]),
    [capabilities],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      isAdmin: (user?.role ?? capabilities.role) === 'admin',
      capabilities,
      can,
      user,
      sessionNotice,
      clearSessionNotice: () => setSessionNotice(null),
      login,
      register,
      logout,
      logoutEverywhere,
      changePassword,
      deleteAccount,
    }),
    [status, capabilities, can, user, sessionNotice, login, register, logout, logoutEverywhere, changePassword, deleteAccount],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
