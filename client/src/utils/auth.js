// Access tokens intentionally live only in memory. The durable credential is
// the HttpOnly refresh cookie issued by the API, so XSS cannot read a session
// credential from localStorage/sessionStorage.
let accessToken = null;

const THEME_KEY = "tracktrail-theme";
// Non-secret client hint ("1" when the user signed in on this browser). It never stores
// any token or PII — it only tells startup auth restoration whether an HttpOnly refresh
// cookie is likely present so anonymous visitors on /login don't trigger a premature 401.
const SESSION_HINT_KEY = "tracktrail:session-active";

export const getAccessToken = () => accessToken;
export const setAccessToken = (token) => {
  accessToken = typeof token === "string" && token ? token : null;
};
export const clearAccessToken = () => {
  accessToken = null;
};

export function hasSessionHint() {
  try {
    return window.localStorage.getItem(SESSION_HINT_KEY) === "1";
  } catch {
    return false;
  }
}

export function markSessionActive() {
  try {
    window.localStorage.setItem(SESSION_HINT_KEY, "1");
  } catch {
    /* storage unavailable */
  }
}

export function clearSessionHint() {
  try {
    window.localStorage.removeItem(SESSION_HINT_KEY);
  } catch {
    /* storage unavailable */
  }
}

export function clearLocalUserData() {
  clearSessionHint();
  for (const storage of ["localStorage", "sessionStorage"]) {
    try {
      const store = window[storage];
      const keys = [];
      for (let i = 0; i < store.length; i += 1) keys.push(store.key(i));
      keys
        .filter((k) => k && k.startsWith("tracktrail") && k !== THEME_KEY)
        .forEach((k) => store.removeItem(k));
    } catch {
      /* storage unavailable */
    }
  }
}
