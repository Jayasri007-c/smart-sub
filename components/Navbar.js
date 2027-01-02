"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { supabase } from "@/lib/supabaseClient";
import {
  clearStoredUser,
  getDashboardPath,
  getRoleLabel,
  SESSION_KEY,
  useSessionUser,
} from "@/lib/auth";

const ROLE_BADGE_STYLES = {
  hod: "bg-indigo-100 text-indigo-800 border-indigo-200",
  faculty: "bg-emerald-100 text-emerald-800 border-emerald-200",
  student: "bg-amber-100 text-amber-800 border-amber-200",
};

export default function Navbar() {
  const user = useSessionUser();
  const pathname = usePathname();
  const router = useRouter();

  const dashboardHref = user ? getDashboardPath(user.role) : "/login";

  async function handleLogout() {
    try {
      await supabase.auth.signOut();
    } catch {
      // Proceed with local cleanup even if remote sign-out fails
    }
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(SESSION_KEY);
    }
    await clearStoredUser();
    router.replace("/login");
  }

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-6">
          <Link
            href={dashboardHref}
            className="flex items-center gap-2 text-lg font-bold tracking-tight text-slate-900"
          >
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-sm font-bold text-white shadow-sm">
              SS
            </span>
            <span>Smart Sub</span>
          </Link>

          {user && (
            <nav className="flex items-center gap-1 text-sm font-medium">
              <Link
                href={dashboardHref}
                className={`rounded-md px-3 py-1.5 transition-colors ${
                  pathname === dashboardHref
                    ? "bg-indigo-50 text-indigo-700"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                Dashboard
              </Link>
              <Link
                href="/profile"
                className={`rounded-md px-3 py-1.5 transition-colors ${
                  pathname === "/profile"
                    ? "bg-indigo-50 text-indigo-700"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                Profile
              </Link>
            </nav>
          )}
        </div>

        {user ? (
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2 text-sm">
              <span className="font-medium text-slate-800">{user.name}</span>
              <span
                className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                  ROLE_BADGE_STYLES[user.role] ||
                  "border-slate-200 bg-slate-100 text-slate-700"
                }`}
              >
                {getRoleLabel(user.role)}
              </span>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 cursor-pointer"
            >
              Logout
            </button>
          </div>
        ) : (
          <Link
            href="/login"
            className="rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-indigo-700"
          >
            Sign in
          </Link>
        )}
      </div>
    </header>
  );
}
