import React, { createContext, useContext, useState, useEffect, useCallback } from "react";

/* ─── Role definitions ─────────────────────────────────────────────────────── */
export type UserRole = "super_admin" | "analyst" | "viewer";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  token: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  isLoggedIn: boolean;
  login: (email: string, password: string) => Promise<{ success: boolean; error?: string }>;
  logout: () => void;
  changePassword: (currentPass: string, newPass: string) => Promise<{ success: boolean; error?: string }>;
  resetPassword: (newPass: string) => Promise<{ success: boolean; error?: string }>;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const SESSION_KEY = "medisoc_session";

/* ─── Mock credential store (replace with real API call when backend arrives) ─ */
const MOCK_USERS: Record<string, { password: string; user: Omit<AuthUser, "token"> }> = {
  "admin@iomt-testbed.local": {
    password: "admin123",
    user: { id: "usr-001", email: "admin@iomt-testbed.local", name: "Super Admin", role: "super_admin" },
  },
  "analyst@iomt-testbed.local": {
    password: "analyst123",
    user: { id: "usr-002", email: "analyst@iomt-testbed.local", name: "SOC Analyst", role: "analyst" },
  },
  "viewer@iomt-testbed.local": {
    password: "viewer123",
    user: { id: "usr-003", email: "viewer@iomt-testbed.local", name: "Read-Only Viewer", role: "viewer" },
  },
};

function generateMockToken(email: string): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `mock.${btoa(email).replace(/=/g, "")}.${ts}.${rand}`;
}

/* ─── Provider ─────────────────────────────────────────────────────────────── */
export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(() => {
    try {
      const stored = sessionStorage.getItem(SESSION_KEY);
      return stored ? (JSON.parse(stored) as AuthUser) : null;
    } catch {
      return null;
    }
  });

  // Keep sessionStorage in sync
  useEffect(() => {
    if (user) {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(user));
    } else {
      sessionStorage.removeItem(SESSION_KEY);
    }
  }, [user]);

  const login = useCallback(
    async (email: string, password: string): Promise<{ success: boolean; error?: string }> => {
      try {
        const res = await fetch("/api/auth/login", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: email.trim(), password }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.user) {
          return { success: false, error: data?.detail ?? "Invalid email or password." };
        }
        const authedUser: AuthUser = {
          id: data.user.id,
          email: data.user.email,
          name: data.user.name,
          role: data.user.role,
          token: `backend.${data.backend_role ?? "session"}.${Date.now().toString(36)}`,
        };
        setUser(authedUser);
        return { success: true };
      } catch {
        const entry = MOCK_USERS[email.trim().toLowerCase()];
        if (!entry || entry.password !== password) {
          return { success: false, error: "Backend auth unreachable and credentials do not match offline fallback." };
        }
        const token = generateMockToken(email);
        setUser({ ...entry.user, token });
        return { success: true };
      }
    },
    [],
  );

  const logout = useCallback(() => {
    fetch("/api/auth/session", { method: "DELETE", credentials: "include" }).catch(() => {});
    setUser(null);
  }, []);

  const changePassword = useCallback(
    async (currentPass: string, newPass: string): Promise<{ success: boolean; error?: string }> => {
      if (!user) return { success: false, error: "Not authenticated" };
      try {
        const res = await fetch("/api/auth/change-password", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ current_password: currentPass, new_password: newPass }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          return { success: false, error: data?.detail ?? "Failed to update password." };
        }
        return { success: true };
      } catch {
        return { success: false, error: "Backend server unreachable." };
      }
    },
    [user]
  );

  const resetPassword = useCallback(
    async (newPass: string): Promise<{ success: boolean; error?: string }> => {
      try {
        const res = await fetch("/api/auth/reset-password", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "admin@iomt-testbed.local", new_password: newPass }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          return { success: false, error: data?.detail ?? "Failed to reset password." };
        }
        return { success: true };
      } catch {
        return { success: false, error: "Backend server unreachable." };
      }
    },
    []
  );

  return (
    <AuthContext.Provider value={{ user, isLoggedIn: !!user, login, logout, changePassword, resetPassword }}>
      {children}
    </AuthContext.Provider>
  );
}

/* ─── Hook ─────────────────────────────────────────────────────────────────── */
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
