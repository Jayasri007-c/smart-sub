"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "./supabaseClient";

export const SESSION_KEY = "smartsub_user";
const AUTH_EVENT = "smartsub-auth-change";

export function getDashboardPath(role) {
  if (role === "hod") return "/hod";
  if (role === "faculty") return "/faculty";
  if (role === "student") return "/student";
  return "/login";
}

export function getRoleLabel(role) {
  if (role === "hod") return "HOD";
  if (role === "faculty") return "Faculty";
  if (role === "student") return "Student";
  return "Guest";
}

export function setStoredUser(user) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(SESSION_KEY, JSON.stringify(user));
  document.cookie = `smartsub_role=${encodeURIComponent(user.role)}; path=/; max-age=604800; SameSite=Lax`;
  window.dispatchEvent(new Event(AUTH_EVENT));
}

export async function clearStoredUser() {
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(SESSION_KEY);
    document.cookie = "smartsub_role=; path=/; max-age=0; SameSite=Lax";
    window.dispatchEvent(new Event(AUTH_EVENT));
  }
  try {
    await supabase.auth.signOut();
  } catch {
    // Ignore remote sign-out errors during cleanup
  }
}

export async function getAuthHeaders() {
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.access_token) return {};
    return { Authorization: `Bearer ${session.access_token}` };
  } catch {
    return {};
  }
}

let cachedRaw = null;
let cachedUser = null;

function getSnapshot() {
  const raw = window.localStorage.getItem(SESSION_KEY);
  if (raw === cachedRaw) return cachedUser;
  cachedRaw = raw;
  if (!raw) {
    cachedUser = null;
    return null;
  }
  try {
    cachedUser = JSON.parse(raw);
  } catch {
    cachedUser = null;
  }
  return cachedUser;
}

function getServerSnapshot() {
  return undefined;
}

function subscribe(callback) {
  window.addEventListener(AUTH_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(AUTH_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

/**
 * Lightweight cached UI session reader (for Navbar / already-signed-in banner).
 * Protected pages MUST use `useVerifiedSession(expectedRole)` instead.
 */
export function useSessionUser() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/**
 * Verifies the active Supabase Auth session with the server via `getUser()`,
 * fetches the authoritative profile row from `public.users` by email, and
 * enforces optional `expectedRole` routing without trusting raw localStorage.
 */
export function useVerifiedSession(expectedRole = null) {
  const router = useRouter();
  const [state, setState] = useState({
    user: null,
    loading: true,
  });

  useEffect(() => {
    let active = true;

    async function verify() {
      try {
        const {
          data: { user: authUser },
          error: authError,
        } = await supabase.auth.getUser();

        if (!active) return;

        if (authError || !authUser?.email) {
          await clearStoredUser();
          if (!active) return;
          setState({ user: null, loading: false });
          router.replace("/login");
          return;
        }

        const email = authUser.email.toLowerCase();
        const { data: profile, error: profileError } = await supabase
          .from("users")
          .select(
            "id, name, email, role, department, subjects, section, reg_no, credit_balance"
          )
          .eq("email", email)
          .maybeSingle();

        if (!active) return;

        if (profileError || !profile) {
          await clearStoredUser();
          if (!active) return;
          setState({ user: null, loading: false });
          router.replace("/login");
          return;
        }

        setStoredUser(profile);

        if (expectedRole && profile.role !== expectedRole) {
          setState({ user: null, loading: false });
          router.replace(getDashboardPath(profile.role));
          return;
        }

        setState({ user: profile, loading: false });
      } catch {
        if (!active) return;
        await clearStoredUser();
        if (!active) return;
        setState({ user: null, loading: false });
        router.replace("/login");
      }
    }

    verify();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") {
        if (typeof window !== "undefined") {
          window.localStorage.removeItem(SESSION_KEY);
          document.cookie = "smartsub_role=; path=/; max-age=0; SameSite=Lax";
          window.dispatchEvent(new Event(AUTH_EVENT));
        }
        if (active) {
          setState({ user: null, loading: false });
          router.replace("/login");
        }
      }
    });

    return () => {
      active = false;
      subscription?.unsubscribe();
    };
  }, [expectedRole, router]);

  return state;
}
