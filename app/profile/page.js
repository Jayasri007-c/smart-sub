"use client";

import { useEffect, useState } from "react";
import Navbar from "@/components/Navbar";
import { supabase } from "@/lib/supabaseClient";
import { getRoleLabel, useVerifiedSession } from "@/lib/auth";

export default function ProfilePage() {
  const { user: sessionUser, loading: authLoading } = useVerifiedSession();

  const [profileState, setProfileState] = useState({
    loadedForId: null,
    profile: null,
    ledger: [],
    hodStats: { totalFaculty: 0, pendingRequests: 0 },
    dbError: "",
  });

  // Change Password form state
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [pwSubmitting, setPwSubmitting] = useState(false);
  const [pwToast, setPwToast] = useState(null);

  async function handleChangePassword(event) {
    event.preventDefault();
    setPwToast(null);

    if (newPassword.length < 6) {
      setPwToast({
        type: "error",
        message: "Password must be at least 6 characters long.",
      });
      return;
    }

    if (newPassword !== confirmPassword) {
      setPwToast({
        type: "error",
        message: "New password and confirmation do not match.",
      });
      return;
    }

    setPwSubmitting(true);
    try {
      const { error } = await supabase.auth.updateUser({
        password: newPassword,
      });

      if (error) {
        setPwToast({
          type: "error",
          message: error.message || "Unable to update password.",
        });
        return;
      }

      setNewPassword("");
      setConfirmPassword("");
      setPwToast({
        type: "success",
        message: "Password updated successfully.",
      });
    } catch {
      setPwToast({
        type: "error",
        message: "Unable to reach authentication service. Please try again.",
      });
    } finally {
      setPwSubmitting(false);
    }
  }

  useEffect(() => {
    if (!sessionUser) return;

    let active = true;

    async function fetchProfileData() {
      try {
        let query = supabase
          .from("users")
          .select(
            "id, name, email, role, department, subjects, section, reg_no, credit_balance"
          )
          .eq("id", sessionUser.id)
          .maybeSingle();

        let { data: userRow, error: userError } = await query;

        if (!userError && !userRow && sessionUser.email) {
          const byEmail = await supabase
            .from("users")
            .select(
              "id, name, email, role, department, subjects, section, reg_no, credit_balance"
            )
            .eq("email", sessionUser.email)
            .maybeSingle();
          userRow = byEmail.data;
          userError = byEmail.error;
        }

        if (userError) {
          if (!active) return;
          setProfileState({
            loadedForId: sessionUser.id,
            profile: sessionUser,
            ledger: [],
            hodStats: { totalFaculty: 0, pendingRequests: 0 },
            dbError:
              userError.message ||
              "Could not fetch live data from Supabase. Showing cached session info.",
          });
          return;
        }

        const resolvedUser = userRow || sessionUser;
        let ledgerRows = [];
        let hodStats = { totalFaculty: 0, pendingRequests: 0 };
        let extraError = "";

        if (resolvedUser.role === "faculty") {
          const { data: ledgerData, error: ledgerError } = await supabase
            .from("credit_ledger")
            .select("id, change, reason, request_id, created_at")
            .eq("faculty_id", resolvedUser.id)
            .order("created_at", { ascending: false })
            .limit(10);

          if (ledgerError) {
            extraError = ledgerError.message;
          } else {
            ledgerRows = ledgerData || [];
          }
        } else if (resolvedUser.role === "hod") {
          const facultyQuery = supabase
            .from("users")
            .select("id", { count: "exact", head: true })
            .eq("role", "faculty");

          if (resolvedUser.department) {
            facultyQuery.eq("department", resolvedUser.department);
          }

          const pendingQuery = supabase
            .from("substitution_requests")
            .select("id", { count: "exact", head: true })
            .eq("status", "pending");

          const [facultyRes, pendingRes] = await Promise.all([
            facultyQuery,
            pendingQuery,
          ]);

          if (facultyRes.error || pendingRes.error) {
            extraError =
              facultyRes.error?.message || pendingRes.error?.message || "";
          } else {
            hodStats = {
              totalFaculty: facultyRes.count ?? 0,
              pendingRequests: pendingRes.count ?? 0,
            };
          }
        }

        if (!active) return;
        setProfileState({
          loadedForId: sessionUser.id,
          profile: resolvedUser,
          ledger: ledgerRows,
          hodStats,
          dbError: extraError,
        });
      } catch {
        if (!active) return;
        setProfileState({
          loadedForId: sessionUser.id,
          profile: sessionUser,
          ledger: [],
          hodStats: { totalFaculty: 0, pendingRequests: 0 },
          dbError:
            "Unable to connect to Supabase. Verify NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY in .env.local.",
        });
      }
    }

    fetchProfileData();

    return () => {
      active = false;
    };
  }, [sessionUser]);

  if (authLoading || !sessionUser) {
    return (
      <div className="min-h-screen bg-slate-50">
        <Navbar />
        <main className="mx-auto max-w-4xl px-4 py-12 text-center text-sm text-slate-500">
          Verifying session...
        </main>
      </div>
    );
  }

  const isLoading = profileState.loadedForId !== sessionUser.id;
  const user =
    !isLoading && profileState.profile ? profileState.profile : sessionUser;
  const { ledger, hodStats, dbError } = profileState;

  return (
    <div className="min-h-screen bg-slate-50">
      <Navbar />

      <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Profile
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Account details loaded from Supabase for{" "}
              <span className="font-medium text-slate-800">{user.name}</span>.
            </p>
          </div>
          <span className="inline-flex items-center rounded-full bg-indigo-100 px-3 py-1 text-xs font-semibold text-indigo-800">
            {getRoleLabel(user.role)}
          </span>
        </div>

        {dbError && (
          <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            <strong className="font-semibold">Supabase notice:</strong>{" "}
            {dbError}
          </div>
        )}

        {isLoading ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 shadow-sm">
            Fetching profile from Supabase...
          </div>
        ) : (
          <div className="space-y-6">
            {/* Faculty Profile */}
            {user.role === "faculty" && (
              <>
                <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <dl className="grid flex-1 grid-cols-1 gap-5 sm:grid-cols-2">
                      <div>
                        <dt className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                          Name
                        </dt>
                        <dd className="mt-1 text-base font-semibold text-slate-900">
                          {user.name}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                          Department
                        </dt>
                        <dd className="mt-1 text-base text-slate-900">
                          {user.department || "—"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                          Email
                        </dt>
                        <dd className="mt-1 text-base text-slate-900">
                          {user.email}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                          Current Credit Balance
                        </dt>
                        <dd
                          className={`mt-1 text-2xl font-bold ${
                            (user.credit_balance ?? 0) > 0
                              ? "text-emerald-700"
                              : (user.credit_balance ?? 0) < 0
                                ? "text-red-700"
                                : "text-slate-900"
                          }`}
                        >
                          {(user.credit_balance ?? 0) > 0
                            ? `+${user.credit_balance}`
                            : (user.credit_balance ?? 0)}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  <div className="mt-6 border-t border-slate-100 pt-5">
                    <h2 className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                      Subjects Taught
                    </h2>
                    {Array.isArray(user.subjects) &&
                    user.subjects.length > 0 ? (
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        {user.subjects.map((subject) => (
                          <span
                            key={subject}
                            className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-800"
                          >
                            {subject}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="mt-2 text-sm text-slate-500">
                        No subjects assigned yet.
                      </p>
                    )}
                  </div>
                </section>

                <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <h2 className="text-lg font-semibold text-slate-900">
                    Recent Credit Ledger
                  </h2>
                  <p className="mt-1 text-sm text-slate-500">
                    Latest substitution credit adjustments from{" "}
                    <code className="rounded bg-slate-100 px-1 py-0.5 text-xs">
                      credit_ledger
                    </code>
                    .
                  </p>

                  {ledger.length === 0 ? (
                    <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">
                      No credit ledger entries recorded yet.
                    </div>
                  ) : (
                    <div className="mt-4 overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <thead>
                          <tr className="border-b border-slate-200 text-xs font-semibold tracking-wider text-slate-500 uppercase">
                            <th className="py-2.5 pr-4">Date</th>
                            <th className="py-2.5 pr-4">Reason</th>
                            <th className="py-2.5 text-right">Change</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {ledger.map((row) => (
                            <tr key={row.id}>
                              <td className="py-3 pr-4 whitespace-nowrap text-slate-600">
                                {row.created_at
                                  ? new Date(
                                      row.created_at
                                    ).toLocaleDateString()
                                  : "—"}
                              </td>
                              <td className="py-3 pr-4 text-slate-800">
                                {row.reason || "Substitution adjustment"}
                              </td>
                              <td
                                className={`py-3 text-right font-semibold ${
                                  row.change > 0
                                    ? "text-emerald-700"
                                    : row.change < 0
                                      ? "text-red-700"
                                      : "text-slate-700"
                                }`}
                              >
                                {row.change > 0 ? `+${row.change}` : row.change}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              </>
            )}

            {/* HOD Profile */}
            {user.role === "hod" && (
              <>
                <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <dl className="grid grid-cols-1 gap-5 sm:grid-cols-3">
                    <div>
                      <dt className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                        Name
                      </dt>
                      <dd className="mt-1 text-base font-semibold text-slate-900">
                        {user.name}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                        Department
                      </dt>
                      <dd className="mt-1 text-base text-slate-900">
                        {user.department || "—"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                        Email
                      </dt>
                      <dd className="mt-1 text-base text-slate-900">
                        {user.email}
                      </dd>
                    </div>
                  </dl>
                </section>

                <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                    <p className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                      Total Faculty ({user.department || "Dept"})
                    </p>
                    <p className="mt-2 text-3xl font-bold text-indigo-700">
                      {hodStats.totalFaculty}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                    <p className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                      Total Pending Requests
                    </p>
                    <p className="mt-2 text-3xl font-bold text-amber-600">
                      {hodStats.pendingRequests}
                    </p>
                  </div>
                </section>
              </>
            )}

            {/* Student Profile */}
            {user.role === "student" && (
              <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <dl className="grid grid-cols-1 gap-5 sm:grid-cols-3">
                  <div>
                    <dt className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                      Name
                    </dt>
                    <dd className="mt-1 text-base font-semibold text-slate-900">
                      {user.name}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                      Section
                    </dt>
                    <dd className="mt-1 text-base text-slate-900">
                      {user.section || "—"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
                      Registration Number
                    </dt>
                    <dd className="mt-1 font-mono text-base font-medium text-slate-900">
                      {user.reg_no || "—"}
                    </dd>
                  </div>
                </dl>
              </section>
            )}

            {/* Change Password Card (all roles) */}
            <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
              <h2 className="text-lg font-semibold text-slate-900">
                Change Password
              </h2>
              <p className="mt-1 text-sm text-slate-500">
                Update your Supabase Auth password anytime.
              </p>

              <form
                onSubmit={handleChangePassword}
                className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2"
              >
                <div>
                  <label
                    htmlFor="new-password"
                    className="block text-xs font-semibold tracking-wider text-slate-600 uppercase"
                  >
                    New Password
                  </label>
                  <div className="relative mt-1">
                    <input
                      id="new-password"
                      type={showNewPassword ? "text" : "password"}
                      required
                      minLength={6}
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="Minimum 6 characters"
                      className="block w-full rounded-lg border border-slate-300 py-2 pr-10 pl-3 text-sm text-slate-900 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPassword((prev) => !prev)}
                      aria-label={
                        showNewPassword ? "Hide password" : "Show password"
                      }
                      className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 transition hover:text-slate-600 cursor-pointer"
                    >
                      {showNewPassword ? (
                        <svg
                          className="h-4 w-4"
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
                          className="h-4 w-4"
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

                <div>
                  <label
                    htmlFor="confirm-password"
                    className="block text-xs font-semibold tracking-wider text-slate-600 uppercase"
                  >
                    Confirm Password
                  </label>
                  <input
                    id="confirm-password"
                    type={showNewPassword ? "text" : "password"}
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter new password"
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
                  />
                </div>

                {pwToast && (
                  <div
                    role={pwToast.type === "error" ? "alert" : "status"}
                    className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm sm:col-span-2 ${
                      pwToast.type === "error"
                        ? "border-red-200 bg-red-50 text-red-700"
                        : "border-emerald-200 bg-emerald-50 text-emerald-800"
                    }`}
                  >
                    <span>{pwToast.message}</span>
                    <button
                      type="button"
                      onClick={() => setPwToast(null)}
                      className="text-xs font-semibold opacity-80 hover:opacity-100 cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                <div className="sm:col-span-2">
                  <button
                    type="submit"
                    disabled={pwSubmitting}
                    className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
                  >
                    {pwSubmitting ? "Updating..." : "Update Password"}
                  </button>
                </div>
              </form>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
