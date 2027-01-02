"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { supabase } from "@/lib/supabaseClient";
import {
  getDashboardPath,
  getRoleLabel,
  setStoredUser,
  useSessionUser,
} from "@/lib/auth";

const FEATURES = [
  {
    title: "Smart Matching",
    description:
      "Ranks eligible free faculty by subject, department, swap credits, and daily workload.",
    icon: (
      <svg
        className="h-5 w-5"
        fill="none"
        viewBox="0 0 24 24"
        strokeWidth="1.8"
        stroke="currentColor"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z"
        />
      </svg>
    ),
  },
  {
    title: "3-Hour Lab Protection",
    description:
      "Keeps continuous lab blocks intact first, with 1-hour split or HOD fallback when needed.",
    icon: (
      <svg
        className="h-5 w-5"
        fill="none"
        viewBox="0 0 24 24"
        strokeWidth="1.8"
        stroke="currentColor"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M9.75 3.104v5.714a2.25 2.25 0 01-.659 1.591L5 14.5M9.75 3.104c-.251.023-.501.05-.75.082m.75-.082a24.301 24.301 0 014.5 0m0 0v5.714c0 .597.237 1.17.659 1.591L19.8 15.3M14.25 3.104c.251.023.501.05.75.082M19.8 15.3l-1.57.393A9.065 9.065 0 0112 15a9.065 9.065 0 00-6.23-.693L5 14.5m14.8.8l1.402 1.402c1.232 1.232.65 3.318-1.067 3.611A48.309 48.309 0 0112 21c-2.773 0-5.491-.235-8.135-.687-1.718-.293-2.3-2.379-1.067-3.61L5 14.5"
        />
      </svg>
    ),
  },
  {
    title: "Live Timetable Sync",
    description:
      "Instant Realtime updates keep faculty, HOD, and student class schedules in sync.",
    icon: (
      <svg
        className="h-5 w-5"
        fill="none"
        viewBox="0 0 24 24"
        strokeWidth="1.8"
        stroke="currentColor"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182m0-4.991v4.99"
        />
      </svg>
    ),
  },
  {
    title: "Fair Credit Ledger",
    description:
      "Atomic credit tracking with neutral mutual swaps and a transparent audit history.",
    icon: (
      <svg
        className="h-5 w-5"
        fill="none"
        viewBox="0 0 24 24"
        strokeWidth="1.8"
        stroke="currentColor"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M12 3v17.25m0 0c-1.472 0-2.882.265-4.185.75M12 20.25c1.472 0 2.882.265 4.185.75M18.75 4.97A48.416 48.416 0 0012 4.5c-2.291 0-4.545.16-6.75.47m13.5 0c1.01.143 2.01.317 3 .52m-3-.52l2.62 10.726c.122.499-.106 1.028-.589 1.202a5.988 5.988 0 01-2.031.352 5.988 5.988 0 01-2.031-.352c-.483-.174-.711-.703-.59-1.202L18.75 4.971zm-16.5.52c.99-.203 1.99-.377 3-.52m0 0l2.62 10.726c.122.499-.106 1.028-.589 1.202a5.989 5.989 0 01-2.031.352 5.989 5.989 0 01-2.031-.352c-.483-.174-.711-.703-.59-1.202L5.25 4.971z"
        />
      </svg>
    ),
  },
];

export default function LoginPage() {
  const router = useRouter();
  const currentUser = useSessionUser();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  // Inline Forgot Password flow
  const [showReset, setShowReset] = useState(false);
  const [resetEmail, setResetEmail] = useState("");
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const [resetMessage, setResetMessage] = useState("");
  const [resetError, setResetError] = useState("");

  async function handleEmailLogin(event) {
    event.preventDefault();
    setError("");
    setSubmitting(true);

    try {
      const normalizedEmail = email.trim().toLowerCase();
      const { data: authData, error: authError } =
        await supabase.auth.signInWithPassword({
          email: normalizedEmail,
          password,
        });

      if (authError) {
        setError(authError.message || "Invalid email or password.");
        return;
      }

      const authEmail = (authData.user?.email || normalizedEmail).toLowerCase();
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
            "Signed in, but no matching user profile was found. Contact the HOD office."
        );
        return;
      }

      setStoredUser(profile);
      router.push(getDashboardPath(profile.role));
    } catch {
      setError("Unable to reach authentication service. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleForgotPassword(event) {
    event.preventDefault();
    setResetError("");
    setResetMessage("");
    setResetSubmitting(true);

    try {
      const redirectTo =
        typeof window !== "undefined"
          ? `${window.location.origin}/profile`
          : undefined;

      const { error: authError } = await supabase.auth.resetPasswordForEmail(
        resetEmail.trim().toLowerCase(),
        redirectTo ? { redirectTo } : undefined
      );

      if (authError) {
        setResetError(
          authError.message || "Unable to send reset link. Please try again."
        );
        return;
      }

      setResetMessage(
        "If an account exists for this email, a password reset link has been sent."
      );
    } catch {
      setResetError("Unable to reach authentication service. Please try again.");
    } finally {
      setResetSubmitting(false);
    }
  }

  function openForgotPassword() {
    setError("");
    setResetError("");
    setResetMessage("");
    setResetEmail(email.trim());
    setShowReset(true);
  }

  function backToSignIn() {
    setResetError("");
    setResetMessage("");
    setShowReset(false);
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10 sm:px-6 lg:px-8">
      <div className="w-full max-w-5xl space-y-6">
        {/* Already signed in banner */}
        {currentUser && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm text-indigo-900">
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

        <div className="grid grid-cols-1 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm lg:grid-cols-12">
          {/* Left Column — About Smart Sub */}
          <section className="flex flex-col justify-between bg-slate-900 p-8 text-white sm:p-10 lg:col-span-7">
            <div>
              <div className="flex items-center gap-3">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500 text-sm font-bold text-white shadow-sm">
                  SS
                </span>
                <span className="rounded-full bg-white/10 px-3 py-1 text-xs font-medium text-indigo-200">
                  SVECW &bull; CSE Department
                </span>
              </div>

              <h1 className="mt-6 text-3xl font-bold tracking-tight text-white sm:text-4xl">
                Smart Sub &mdash; SVECW
              </h1>
              <p className="mt-3 max-w-xl text-sm leading-relaxed text-slate-300 sm:text-base">
                Automated faculty substitution, fair swap credits, and live
                timetable updates for CSE.
              </p>

              <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2">
                {FEATURES.map((feature) => (
                  <div
                    key={feature.title}
                    className="rounded-xl border border-white/10 bg-white/5 p-4"
                  >
                    <div className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-500/20 text-indigo-300">
                      {feature.icon}
                    </div>
                    <h2 className="mt-3 text-sm font-semibold text-white">
                      {feature.title}
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-slate-300">
                      {feature.description}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            <p className="mt-8 border-t border-white/10 pt-5 text-xs text-slate-400">
              Predefined accounts only. Contact the department HOD office for
              access.
            </p>
          </section>

          {/* Right Column — Direct Sign In / Forgot Password */}
          <section className="flex flex-col justify-center bg-white p-8 sm:p-10 lg:col-span-5">
            {!showReset ? (
              <>
                <div>
                  <h2 className="text-xl font-bold tracking-tight text-slate-900">
                    Sign in
                  </h2>
                  <p className="mt-1 text-sm text-slate-500">
                    Enter your SVECW credentials to access your dashboard.
                  </p>
                </div>

                <form onSubmit={handleEmailLogin} className="mt-6 space-y-4">
                  <div>
                    <label
                      htmlFor="login-email"
                      className="block text-sm font-medium text-slate-700"
                    >
                      Email address
                    </label>
                    <input
                      id="login-email"
                      type="email"
                      required
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@svecw.edu.in"
                      className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm text-slate-900 shadow-xs outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
                    />
                    <p className="mt-1.5 text-xs text-slate-500">
                      Students: use your regno@svecw.edu.in email.
                    </p>
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="login-password"
                        className="block text-sm font-medium text-slate-700"
                      >
                        Password
                      </label>
                      <button
                        type="button"
                        onClick={openForgotPassword}
                        className="text-xs font-medium text-indigo-600 transition hover:text-indigo-800 hover:underline cursor-pointer"
                      >
                        Forgot password?
                      </button>
                    </div>
                    <div className="relative mt-1">
                      <input
                        id="login-password"
                        type={showPassword ? "text" : "password"}
                        required
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Enter your password"
                        className="block w-full rounded-lg border border-slate-300 py-2.5 pr-10 pl-3 text-sm text-slate-900 shadow-xs outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={
                          showPassword ? "Hide password" : "Show password"
                        }
                        className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 transition hover:text-slate-600 cursor-pointer"
                      >
                        {showPassword ? (
                          <svg
                            className="h-4.5 w-4.5"
                            fill="none"
                            viewBox="0 0 24 24"
                            strokeWidth="1.8"
                            stroke="currentColor"
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88"
                            />
                          </svg>
                        ) : (
                          <svg
                            className="h-4.5 w-4.5"
                            fill="none"
                            viewBox="0 0 24 24"
                            strokeWidth="1.8"
                            stroke="currentColor"
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z"
                            />
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                            />
                          </svg>
                        )}
                      </button>
                    </div>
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
              </>
            ) : (
              <>
                <div>
                  <h2 className="text-xl font-bold tracking-tight text-slate-900">
                    Reset password
                  </h2>
                  <p className="mt-1 text-sm text-slate-500">
                    Enter your registered email and we&apos;ll send you a reset
                    link.
                  </p>
                </div>

                <form onSubmit={handleForgotPassword} className="mt-6 space-y-4">
                  <div>
                    <label
                      htmlFor="reset-email"
                      className="block text-sm font-medium text-slate-700"
                    >
                      Email address
                    </label>
                    <input
                      id="reset-email"
                      type="email"
                      required
                      autoComplete="email"
                      value={resetEmail}
                      onChange={(e) => setResetEmail(e.target.value)}
                      placeholder="name@svecw.edu.in"
                      className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm text-slate-900 shadow-xs outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
                    />
                  </div>

                  {resetError && (
                    <div
                      role="alert"
                      className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
                    >
                      {resetError}
                    </div>
                  )}

                  {resetMessage && (
                    <div
                      role="status"
                      className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800"
                    >
                      {resetMessage}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={resetSubmitting}
                    className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
                  >
                    {resetSubmitting ? "Sending link..." : "Send reset link"}
                  </button>

                  <div className="text-center">
                    <button
                      type="button"
                      onClick={backToSignIn}
                      className="text-sm font-medium text-indigo-600 transition hover:text-indigo-800 hover:underline cursor-pointer"
                    >
                      Back to Sign in
                    </button>
                  </div>
                </form>
              </>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
