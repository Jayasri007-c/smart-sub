"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { supabase } from "@/lib/supabaseClient";
import {
  getDashboardPath,
  getRoleLabel,
  SEED_USERS,
  setStoredUser,
  useSessionUser,
} from "@/lib/auth";

const ROLE_GROUPS = [
  {
    key: "hod",
    title: "Head of Department (Admin)",
    badgeClass: "bg-indigo-100 text-indigo-800",
  },
  {
    key: "faculty",
    title: "CSE Faculty",
    badgeClass: "bg-emerald-100 text-emerald-800",
  },
  {
    key: "student",
    title: "Students",
    badgeClass: "bg-amber-100 text-amber-800",
  },
];

export default function LoginPage() {
  const router = useRouter();
  const currentUser = useSessionUser();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  function completeLogin(user) {
    setStoredUser(user);
    router.push(getDashboardPath(user.role));
  }

  async function handleEmailLogin(event) {
    event.preventDefault();
    setError("");
    setSubmitting(true);

    try {
      const { data: authData, error: authError } =
        await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });

      if (authError) {
        setError(authError.message || "Invalid email or password.");
        return;
      }

      const authEmail = authData.user?.email || email.trim();
      const { data: profile, error: profileError } = await supabase
        .from("users")
        .select(
          "id, name, email, role, department, subjects, section, reg_no, credit_balance"
        )
        .eq("email", authEmail)
        .maybeSingle();

      if (profileError || !profile) {
        setError(
          profileError?.message ||
            "Signed in with Supabase Auth, but no matching record was found in the users table."
        );
        return;
      }

      completeLogin(profile);
    } catch {
      setError("Unable to reach Supabase Auth. Check your .env.local keys.");
    } finally {
      setSubmitting(false);
    }
  }

  function handleSeedLogin(user) {
    setError("");
    completeLogin(user);
  }

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-10 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-5xl">
        {/* Header */}
        <div className="mb-8 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-600 text-lg font-bold text-white shadow-sm">
            SS
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">
            Smart Sub
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Automated Faculty Substitution &amp; Smart Scheduling Engine — SVECW
          </p>
        </div>

        {/* Already signed in banner */}
        {currentUser && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm text-indigo-900">
            <span>
              Currently signed in as{" "}
              <strong className="font-semibold">{currentUser.name}</strong> (
              {getRoleLabel(currentUser.role)}).
            </span>
            <Link
              href={getDashboardPath(currentUser.role)}
              className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-indigo-700"
            >
              Go to Dashboard
            </Link>
          </div>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Standard Supabase Auth Form */}
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm lg:col-span-5">
            <h2 className="text-lg font-semibold text-slate-900">
              Sign in with Email
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Use your registered SVECW Supabase Auth account.
            </p>

            <form onSubmit={handleEmailLogin} className="mt-6 space-y-4">
              <div>
                <label
                  htmlFor="email"
                  className="block text-sm font-medium text-slate-700"
                >
                  Email address
                </label>
                <input
                  id="email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@svecw.edu.in"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
                />
              </div>

              <div>
                <label
                  htmlFor="password"
                  className="block text-sm font-medium text-slate-700"
                >
                  Password
                </label>
                <input
                  id="password"
                  type="password"
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 shadow-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
                />
              </div>

              {error && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
                >
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
              >
                {submitting ? "Signing in..." : "Sign in"}
              </button>
            </form>
          </section>

          {/* Demo Role Switcher / Seed Login */}
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">
                  Demo Role Switcher
                </h2>
                <p className="mt-1 text-sm text-slate-500">
                  Click any seeded SVECW account to jump straight into its
                  dashboard (stored in localStorage for quick testing).
                </p>
              </div>
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">
                8 Seed Users
              </span>
            </div>

            <div className="mt-5 space-y-5">
              {ROLE_GROUPS.map((group) => {
                const users = SEED_USERS.filter((u) => u.role === group.key);
                return (
                  <div key={group.key}>
                    <h3 className="mb-2 text-xs font-semibold tracking-wider text-slate-500 uppercase">
                      {group.title}
                    </h3>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {users.map((user) => (
                        <button
                          key={user.id}
                          type="button"
                          onClick={() => handleSeedLogin(user)}
                          className="group flex flex-col items-start rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-left transition hover:border-indigo-400 hover:bg-indigo-50/50 cursor-pointer"
                        >
                          <div className="flex w-full items-center justify-between gap-2">
                            <span className="truncate text-sm font-semibold text-slate-900 group-hover:text-indigo-700">
                              {user.name}
                            </span>
                            <span
                              className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${group.badgeClass}`}
                            >
                              {getRoleLabel(user.role)}
                            </span>
                          </div>
                          <span className="mt-0.5 truncate text-xs text-slate-500">
                            {user.role === "student"
                              ? `${user.section} • ${user.reg_no}`
                              : `${user.department} • ${user.email}`}
                          </span>
                          {user.role === "faculty" && (
                            <span className="mt-1.5 text-[11px] font-medium text-slate-600">
                              Credits:{" "}
                              <span
                                className={
                                  user.credit_balance > 0
                                    ? "text-emerald-700"
                                    : user.credit_balance < 0
                                      ? "text-red-700"
                                      : "text-slate-700"
                                }
                              >
                                {user.credit_balance > 0
                                  ? `+${user.credit_balance}`
                                  : user.credit_balance}
                              </span>
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
