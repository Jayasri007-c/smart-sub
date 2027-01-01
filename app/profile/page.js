"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Navbar from "@/components/Navbar";
import { supabase } from "@/lib/supabaseClient";
import { getRoleLabel, useSessionUser } from "@/lib/auth";

export default function ProfilePage() {
  const router = useRouter();
  const sessionUser = useSessionUser();

  const [profileState, setProfileState] = useState({
    loadedForId: null,
    profile: null,
    ledger: [],
    hodStats: { totalFaculty: 0, pendingRequests: 0 },
    dbError: "",
  });

  useEffect(() => {
    if (sessionUser === null) {
      router.replace("/login");
    }
  }, [sessionUser, router]);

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

  if (!sessionUser) {
    return (
      <div className="min-h-screen bg-slate-50">
        <Navbar />
        <main className="mx-auto max-w-4xl px-4 py-12 text-center text-sm text-slate-500">
          Loading profile...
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
          </div>
        )}
      </main>
    </div>
  );
}
