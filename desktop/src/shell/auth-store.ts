// Logged-in user and token. The token is kept in the OS-encrypted secure store.
import { create } from "zustand";
import type { Capability, Role, UserOut } from "../api/types";
import { desktop } from "./desktop-bridge";

const TOKEN_KEY = "auth-token";
const USER_KEY = "auth-user";

interface AuthState {
  token: string | null;
  user: UserOut | null;
  /** When this person logged in, or the app opened with a saved login. */
  signedInAt: number;
  ready: boolean; // true once the saved session has been loaded
  /** Department capabilities from /auth/me; null until loaded. Never persisted: always re-read. */
  capabilities: Capability[] | null;
  setCapabilities(capabilities: Capability[] | null): void;
  login(token: string, user: UserOut): Promise<void>;
  /** True after the server ended the session, so the login page can say why it is shown. */
  sessionEnded: boolean;
  /** `sessionEnded` is true when the server refused the session instead of the user logging out. */
  logout(sessionEnded?: boolean): void;
  restore(): Promise<void>;
  hasRole(...roles: Role[]): boolean;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  token: null,
  user: null,
  signedInAt: Date.now(),
  ready: false,
  capabilities: null,
  sessionEnded: false,
  setCapabilities(capabilities) {
    set({ capabilities });
  },
  async login(token, user) {
    set({ token, user, signedInAt: Date.now(), ready: true, capabilities: null, sessionEnded: false });
    await desktop.secureStore.set(TOKEN_KEY, token);
    await desktop.secureStore.set(USER_KEY, JSON.stringify(user));
  },
  logout(sessionEnded = false) {
    set({ token: null, user: null, ready: true, capabilities: null, sessionEnded: sessionEnded && get().token !== null });
    void desktop.secureStore.set(TOKEN_KEY, null);
    void desktop.secureStore.set(USER_KEY, null);
  },
  async restore() {
    const [token, userJson] = await Promise.all([
      desktop.secureStore.get(TOKEN_KEY),
      desktop.secureStore.get(USER_KEY),
    ]);
    let user: UserOut | null = null;
    try { user = userJson ? (JSON.parse(userJson) as UserOut) : null; } catch { user = null; }
    set({ token: token && user ? token : null, user: token ? user : null, signedInAt: Date.now(), ready: true });
  },
  hasRole(...roles) {
    const role = get().user?.role;
    return role === "admin" || (role !== undefined && roles.includes(role));
  },
}));
