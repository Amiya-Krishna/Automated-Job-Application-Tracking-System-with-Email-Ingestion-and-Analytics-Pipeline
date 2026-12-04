import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import api, { isBlockedError, refreshAccessToken } from "../api";
import {
  clearAccessToken,
  clearLocalUserData,
  clearSessionHint,
  getAccessToken,
  hasSessionHint,
  markSessionActive,
  setAccessToken,
} from "../utils/auth";

const PUBLIC_AUTH_PATHS = /^(\/|\/login(?:\/[^/]+)?|\/register|\/forgot-password|\/reset-password)\/?$/i;

function isPublicPath(pathname) {
  return PUBLIC_AUTH_PATHS.test(String(pathname || "/"));
}

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const location = useLocation();
  const [status, setStatus] = useState("loading");
  const [user, setUser] = useState(null);
  const [sessionNotice, setSessionNotice] = useState(null);
  // Incremented on every login/logout/endSession/restore so a stale in-flight restore()
  // can never overwrite a newer login() state or double-clear an active user session.
  const authEpochRef = useRef(0);
  const initialPathRef = useRef(location?.pathname || "/");

  const clearSessionNotice = useCallback(() => setSessionNotice(null), []);

  // Ends the local session without calling the API (e.g. blocked or deleted account).
  const endSession = useCallback((notice) => {
    authEpochRef.current += 1;
    clearAccessToken();
    clearLocalUserData();
    setUser(null);
    setStatus("anonymous");
    setSessionNotice(notice || null);
  }, []);

  const restore = useCallback(async ({ forceRefresh = false } = {}) => {
    const epoch = ++authEpochRef.current;
    setStatus("loading");

    // A web Gmail OAuth flow leaves the SPA in a top-level navigation. The normal
    // access token is memory-only, so consume the short-lived same-tab handoff first.
    let hadOAuthHandoff = false;
    try {
      const raw = sessionStorage.getItem("tracktrail:web-oauth-handoff");
      if (raw) {
        sessionStorage.removeItem("tracktrail:web-oauth-handoff");
        const handoff = JSON.parse(raw);
        if (handoff?.token && Number(handoff.expiresAt) > Date.now()) {
          setAccessToken(handoff.token);
          markSessionActive();
          hadOAuthHandoff = true;
        }
      }
    } catch {
      sessionStorage.removeItem("tracktrail:web-oauth-handoff");
    }

    const activeToken = getAccessToken();
    const shouldAttemptRefresh =
      !activeToken &&
      (forceRefresh || hadOAuthHandoff || hasSessionHint() || !isPublicPath(initialPathRef.current));

    if (!activeToken && !shouldAttemptRefresh) {
      if (authEpochRef.current === epoch) {
        setUser(null);
        setStatus("anonymous");
      }
      return;
    }

    try {
      // Prefer the restored OAuth access token. Otherwise restore from the HttpOnly cookie.
      if (!getAccessToken()) await refreshAccessToken();
      if (authEpochRef.current !== epoch) return;
      const { data } = await api.get("/auth/me");
      if (authEpochRef.current !== epoch) return;
      markSessionActive();
      setUser(data.user);
      setStatus("authenticated");
    } catch (error) {
      if (authEpochRef.current !== epoch) return;
      clearAccessToken();
      clearSessionHint();
      setUser(null);
      setStatus("anonymous");
      if (isBlockedError(error)) {
        setSessionNotice({ kind: "blocked", message: error.userMessage || error.response?.data?.message });
      }
    }
  }, []);

  useEffect(() => {
    restore();
    const ended = (event) => {
      authEpochRef.current += 1;
      clearAccessToken();
      clearSessionHint();
      setUser(null);
      setStatus("anonymous");
      const d = event?.detail;
      if (d?.reason === "blocked") {
        setSessionNotice({ kind: "blocked", message: d.message });
      }
    };
    window.addEventListener("tracktrail:session-ended", ended);
    return () => {
      authEpochRef.current += 1;
      window.removeEventListener("tracktrail:session-ended", ended);
    };
  }, [restore]);

  const login = useCallback((data) => {
    authEpochRef.current += 1;
    const token = data?.accessToken || data?.token;
    setAccessToken(token);
    if (token) markSessionActive();
    setUser(data.user);
    setStatus("authenticated");
    setSessionNotice(null);
  }, []);

  const logout = useCallback(async () => {
    authEpochRef.current += 1;
    try {
      await api.post("/auth/logout", undefined, { _skipAuthRefresh: true });
    } catch {
      /* local sign-out still succeeds */
    }
    clearAccessToken();
    clearSessionHint();
    setUser(null);
    setStatus("anonymous");
  }, []);

  const isAdmin = user?.role === "admin";
  const value = useMemo(
    () => ({ status, user, isAdmin, login, logout, restore, endSession, sessionNotice, clearSessionNotice }),
    [status, user, isAdmin, login, logout, restore, endSession, sessionNotice, clearSessionNotice],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(required = true) {
  const context = useContext(AuthContext);
  if (!context && required) throw new Error("useAuth must be used within AuthProvider");
  return context || {
    status: "anonymous",
    user: null,
    isAdmin: false,
    logout: async () => {
      clearAccessToken();
      clearSessionHint();
    },
    endSession: () => {
      clearAccessToken();
      clearSessionHint();
    },
    sessionNotice: null,
    clearSessionNotice: () => {},
  };
}
