"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Navbar from "@/components/Navbar";
import { supabase } from "@/lib/supabaseClient";
import { getAuthHeaders, useVerifiedSession } from "@/lib/auth";
import {
  formatPeriodRange,
  formatPeriodTime,
  formatShortDate,
} from "@/lib/periodTimes";

const REQUEST_FILTERS = [
  { key: "escalated", label: "Escalated" },
  { key: "pending", label: "Pending" },
  { key: "accepted", label: "Accepted" },
  { key: "all", label: "All" },
];

function parseLocalDate(dateStr) {
  if (!dateStr) return null;
  const parts = String(dateStr).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function getWeekdayFromIso(dateStr) {
  const d = parseLocalDate(dateStr);
  return d ? d.toLocaleDateString("en-US", { weekday: "long" }) : "";
}

function getInclusiveDays(startStr, endStr) {
  const s = parseLocalDate(startStr);
  const e = parseLocalDate(endStr);
  if (!s || !e || e < s) return 0;
  return Math.round((e.getTime() - s.getTime()) / (24 * 60 * 60 * 1000)) + 1;
}

function isExtendedLeaveRow(leave) {
  return (
    leave.status === "escalated" ||
    getInclusiveDays(leave.start_date, leave.end_date) > 7
  );
}

function creditBadgeClass(balance) {
  const val = Number(balance ?? 0);
  if (val > 0) return "border-emerald-200 bg-emerald-50 text-emerald-800";
  if (val < 0) return "border-rose-200 bg-rose-50 text-rose-800";
  return "border-slate-200 bg-slate-100 text-slate-700";
}

function statusBadgeClass(status) {
  if (status === "escalated") {
    return "border-rose-300 bg-rose-100 text-rose-800";
  }
  if (status === "pending") {
    return "border-amber-200 bg-amber-100 text-amber-800";
  }
  if (status === "accepted" || status === "approved") {
    return "border-emerald-200 bg-emerald-100 text-emerald-800";
  }
  return "border-slate-200 bg-slate-100 text-slate-600";
}

export default function HodDashboardPage() {
  const { user, loading: authLoading } = useVerifiedSession("hod");

  const [filter, setFilter] = useState("escalated");
  const [assignSelections, setAssignSelections] = useState({});
  const [matchHints, setMatchHints] = useState({});
  const [matchingId, setMatchingId] = useState(null);
  const [leaveCoverSelections, setLeaveCoverSelections] = useState({});
  const [expandedFacultyIds, setExpandedFacultyIds] = useState({});
  const [busyKey, setBusyKey] = useState(null);
  const [toast, setToast] = useState(null);

  const [dataState, setDataState] = useState({
    loading: true,
    department: "",
    users: [],
    timetables: [],
    requests: [],
    leaves: [],
    ledger: [],
    dbError: "",
    realtimeStatus: "connecting",
  });

  const loadDashboard = useCallback(
    async ({ silent = false } = {}) => {
      if (!user || user.role !== "hod") return;
      if (!silent) {
        setDataState((prev) => ({ ...prev, loading: true, dbError: "" }));
      }

      try {
        const [usersRes, ttRes, reqRes, leavesRes, ledgerRes] =
          await Promise.all([
            supabase
              .from("users")
              .select(
                "id, name, email, role, department, subjects, credit_balance"
              )
              .order("name", { ascending: true }),
            supabase
              .from("timetables")
              .select(
                "id, faculty_id, day_of_week, start_period, duration, block_id, subject, section, room"
              ),
            supabase
              .from("substitution_requests")
              .select(
                "id, leave_id, timetable_id, requester_id, substitute_id, date, start_period, duration, mode, swap_timetable_id, status, handover_note, created_at, expires_at"
              )
              .order("date", { ascending: true })
              .order("start_period", { ascending: true }),
            supabase
              .from("leaves")
              .select("id, faculty_id, start_date, end_date, reason, status")
              .order("start_date", { ascending: true }),
            supabase
              .from("credit_ledger")
              .select("id, faculty_id, change, reason, request_id, created_at")
              .order("created_at", { ascending: false })
              .limit(100),
          ]);

        const firstErr =
          usersRes.error ||
          ttRes.error ||
          reqRes.error ||
          leavesRes.error ||
          ledgerRes.error;

        if (firstErr) {
          setDataState((prev) => ({
            ...prev,
            loading: false,
            dbError: firstErr.message,
          }));
          return;
        }

        setDataState((prev) => ({
          ...prev,
          loading: false,
          department: user.department || "CSE",
          users: usersRes.data || [],
          timetables: ttRes.data || [],
          requests: reqRes.data || [],
          leaves: leavesRes.data || [],
          ledger: ledgerRes.data || [],
          dbError: "",
        }));
      } catch {
        setDataState((prev) => ({
          ...prev,
          loading: false,
          dbError:
            "Unable to connect to Supabase. Verify NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY in .env.local.",
        }));
      }
    },
    [user]
  );

  useEffect(() => {
    if (!user || user.role !== "hod") return;
    const timer = setTimeout(() => {
      loadDashboard();
    }, 0);
    return () => clearTimeout(timer);
  }, [user, loadDashboard]);

  // Realtime sync on substitution_requests, leaves, and users
  useEffect(() => {
    if (!user || user.role !== "hod") return;

    const channel = supabase
      .channel(`hod-live-${user.id}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "substitution_requests" },
        () => loadDashboard({ silent: true })
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "leaves" },
        () => loadDashboard({ silent: true })
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "users" },
        () => loadDashboard({ silent: true })
      )
      .subscribe((status) => {
        setDataState((prev) => ({
          ...prev,
          realtimeStatus: status === "SUBSCRIBED" ? "live" : status.toLowerCase(),
        }));
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [user, loadDashboard]);

  // Derived lookup maps & stats
  const {
    userMap,
    timetableMap,
    facultyList,
    ledgerByFaculty,
    extendedLeaves,
    filteredRequests,
    stats,
  } = useMemo(() => {
    const uMap = new Map(dataState.users.map((u) => [u.id, u]));
    const tMap = new Map(dataState.timetables.map((t) => [t.id, t]));

    // Department faculty sorted lowest credit_balance first (fairness view)
    const deptFilter = user?.department || "";
    const allFaculty = dataState.users.filter((u) => u.role === "faculty");
    const scopedFaculty = deptFilter
      ? allFaculty.filter((u) => u.department === deptFilter)
      : allFaculty;
    const finalFaculty = (scopedFaculty.length > 0 ? scopedFaculty : allFaculty)
      .slice()
      .sort((a, b) => {
        const diff = Number(a.credit_balance ?? 0) - Number(b.credit_balance ?? 0);
        if (diff !== 0) return diff;
        return String(a.name).localeCompare(String(b.name));
      });

    const ledgerMap = new Map();
    for (const row of dataState.ledger) {
      if (!ledgerMap.has(row.faculty_id)) ledgerMap.set(row.faculty_id, []);
      ledgerMap.get(row.faculty_id).push(row);
    }

    const extLeaves = dataState.leaves.filter(isExtendedLeaveRow);

    const escalatedCount = dataState.requests.filter(
      (r) => r.status === "escalated"
    ).length;
    const pendingCount = dataState.requests.filter(
      (r) => r.status === "pending"
    ).length;
    const acceptedCount = dataState.requests.filter(
      (r) => r.status === "accepted"
    ).length;

    const list =
      filter === "all"
        ? [...dataState.requests].sort((a, b) => {
            const rank = (s) =>
              s === "escalated" ? 0 : s === "pending" ? 1 : s === "accepted" ? 2 : 3;
            const rDiff = rank(a.status) - rank(b.status);
            if (rDiff !== 0) return rDiff;
            return a.date.localeCompare(b.date);
          })
        : dataState.requests.filter((r) => r.status === filter);

    return {
      userMap: uMap,
      timetableMap: tMap,
      facultyList: finalFaculty,
      ledgerByFaculty: ledgerMap,
      extendedLeaves: extLeaves,
      filteredRequests: list,
      stats: {
        escalated: escalatedCount,
        pending: pendingCount,
        accepted: acceptedCount,
        extendedLeaves: extLeaves.length,
      },
    };
  }, [dataState, filter, user]);

  async function handleLoadSmartMatch(req) {
    if (!req.timetable_id) return;
    setMatchingId(req.id);
    setToast(null);

    try {
      const params = new URLSearchParams({
        timetable_id: req.timetable_id,
        date: req.date,
        start_period: String(req.start_period),
        duration: String(req.duration || 1),
      });
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/match?${params.toString()}`, { headers });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setToast({
          type: "error",
          message: data.error || "Could not rank free faculty for this slot.",
        });
        return;
      }

      const matches = data.matches || [];
      setMatchHints((prev) => ({ ...prev, [req.id]: matches }));
      if (matches.length > 0) {
        setAssignSelections((prev) => ({ ...prev, [req.id]: matches[0].id }));
        setToast({
          type: "success",
          message: `Found ${matches.length} free faculty member${
            matches.length === 1 ? "" : "s"
          } — top match pre-selected.`,
        });
      } else {
        setToast({
          type: "info",
          message:
            "0 faculty are free for this full block. You can still force-assign manually from the dropdown.",
        });
      }
    } catch {
      setToast({
        type: "error",
        message: "Network error while checking free faculty.",
      });
    } finally {
      setMatchingId(null);
    }
  }

  async function handleForceAssign(req) {
    const candidates = facultyList.filter((f) => f.id !== req.requester_id);
    const chosenId = assignSelections[req.id] || candidates[0]?.id;

    if (!chosenId) {
      setToast({
        type: "error",
        message: "Select a faculty member to assign.",
      });
      return;
    }

    setBusyKey(`assign-${req.id}`);
    setToast(null);

    try {
      // 1. Update substitution_requests to accepted with chosen substitute
      const { error: reqError } = await supabase
        .from("substitution_requests")
        .update({
          substitute_id: chosenId,
          status: "accepted",
          expires_at: null,
        })
        .eq("id", req.id);

      if (reqError) {
        setToast({ type: "error", message: reqError.message });
        return;
      }

      // 2. Adjust credits (+1 substitute, -1 requester) unless neutral mutual swap
      if (req.mode !== "swap") {
        const [{ data: subUser }, { data: origUser }] = await Promise.all([
          supabase
            .from("users")
            .select("credit_balance")
            .eq("id", chosenId)
            .single(),
          supabase
            .from("users")
            .select("credit_balance")
            .eq("id", req.requester_id)
            .single(),
        ]);

        const nextSubBal = Number(subUser?.credit_balance ?? 0) + 1;
        const nextReqBal = Number(origUser?.credit_balance ?? 0) - 1;

        const [subBalRes, reqBalRes, ledgerRes] = await Promise.all([
          supabase
            .from("users")
            .update({ credit_balance: nextSubBal })
            .eq("id", chosenId),
          supabase
            .from("users")
            .update({ credit_balance: nextReqBal })
            .eq("id", req.requester_id),
          supabase.from("credit_ledger").insert([
            {
              faculty_id: chosenId,
              change: 1,
              reason: "HOD force-assigned substitution",
              request_id: req.id,
            },
            {
              faculty_id: req.requester_id,
              change: -1,
              reason: "HOD force-assigned coverage",
              request_id: req.id,
            },
          ]),
        ]);

        const creditErr =
          subBalRes.error || reqBalRes.error || ledgerRes.error;
        if (creditErr) {
          setToast({
            type: "error",
            message: `Assigned, but credit ledger update hit an error: ${creditErr.message}`,
          });
          await loadDashboard({ silent: true });
          return;
        }
      }

      const assignedName = userMap.get(chosenId)?.name || "Faculty";
      setToast({
        type: "success",
        message: `Force-assigned ${assignedName} and updated credit ledger.`,
      });
      await loadDashboard({ silent: true });
    } catch {
      setToast({
        type: "error",
        message: "Failed to force-assign faculty.",
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCancelRequest(req) {
    setBusyKey(`cancel-${req.id}`);
    setToast(null);

    try {
      const { error } = await supabase
        .from("substitution_requests")
        .update({ status: "cancelled" })
        .eq("id", req.id);

      if (error) {
        setToast({ type: "error", message: error.message });
        return;
      }

      setToast({
        type: "success",
        message: "Substitution request cancelled.",
      });
      await loadDashboard({ silent: true });
    } catch {
      setToast({ type: "error", message: "Failed to cancel request." });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleApproveExtendedLeave(leave) {
    const candidates = facultyList.filter((f) => f.id !== leave.faculty_id);
    const coverId = leaveCoverSelections[leave.id] || candidates[0]?.id;
    const coverName = userMap.get(coverId)?.name || "";

    setBusyKey(`leave-approve-${leave.id}`);
    setToast(null);

    try {
      const baseReason = leave.reason?.trim() || "Extended leave";
      const updatedReason = coverName
        ? `${baseReason} — Override cover: ${coverName}`
        : baseReason;

      const { error } = await supabase
        .from("leaves")
        .update({ status: "approved", reason: updatedReason })
        .eq("id", leave.id);

      if (error) {
        setToast({ type: "error", message: error.message });
        return;
      }

      setToast({
        type: "success",
        message: coverName
          ? `Extended leave approved with ${coverName} recorded as override cover.`
          : "Extended leave approved.",
      });
      await loadDashboard({ silent: true });
    } catch {
      setToast({
        type: "error",
        message: "Failed to approve extended leave.",
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRejectExtendedLeave(leave) {
    setBusyKey(`leave-reject-${leave.id}`);
    setToast(null);

    try {
      const { error } = await supabase
        .from("leaves")
        .update({ status: "rejected" })
        .eq("id", leave.id);

      if (error) {
        setToast({ type: "error", message: error.message });
        return;
      }

      setToast({ type: "success", message: "Extended leave rejected/closed." });
      await loadDashboard({ silent: true });
    } catch {
      setToast({
        type: "error",
        message: "Failed to update extended leave.",
      });
    } finally {
      setBusyKey(null);
    }
  }

  function toggleFacultyExpand(facultyId) {
    setExpandedFacultyIds((prev) => ({
      ...prev,
      [facultyId]: !prev[facultyId],
    }));
  }

  if (authLoading || !user) {
    return (
      <div className="min-h-screen bg-slate-50">
        <Navbar />
        <main className="mx-auto max-w-6xl px-4 py-12 text-center text-sm text-slate-500">
          Verifying session...
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <Navbar />

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
        {/* Header */}
        <section className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold tracking-wider text-indigo-600 uppercase">
              HOD Console (Admin) &bull; {dataState.department || user?.department || "CSE"}
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
              Welcome, {user?.role === "hod" ? user.name : "HOD"}
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Manage escalations, force-assignments, extended leaves, and
              department credit fairness.
            </p>
          </div>

          <div className="flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 shadow-xs">
            <span
              className={`h-2 w-2 rounded-full ${
                dataState.realtimeStatus === "live"
                  ? "bg-emerald-500"
                  : "bg-amber-400"
              }`}
            />
            {dataState.realtimeStatus === "live"
              ? "Live updates active"
              : "Connecting live updates..."}
          </div>
        </section>

        {/* Summary Stats Bar */}
        <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="rounded-2xl border border-rose-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-semibold tracking-wider text-rose-600 uppercase">
              Escalated / Needs Action
            </p>
            <p className="mt-2 text-3xl font-bold text-rose-700">
              {stats.escalated}
            </p>
          </div>
          <div className="rounded-2xl border border-amber-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-semibold tracking-wider text-amber-600 uppercase">
              Pending Requests
            </p>
            <p className="mt-2 text-3xl font-bold text-amber-600">
              {stats.pending}
            </p>
          </div>
          <div className="rounded-2xl border border-emerald-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-semibold tracking-wider text-emerald-600 uppercase">
              Accepted Substitutions
            </p>
            <p className="mt-2 text-3xl font-bold text-emerald-700">
              {stats.accepted}
            </p>
          </div>
          <div className="rounded-2xl border border-indigo-200 bg-white p-5 shadow-sm">
            <p className="text-xs font-semibold tracking-wider text-indigo-600 uppercase">
              Extended Leaves
            </p>
            <p className="mt-2 text-3xl font-bold text-indigo-700">
              {stats.extendedLeaves}
            </p>
          </div>
        </section>

        {/* Global Toast */}
        {toast && (
          <div
            role={toast.type === "error" ? "alert" : "status"}
            className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-sm shadow-xs ${
              toast.type === "error"
                ? "border-red-200 bg-red-50 text-red-700"
                : toast.type === "success"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-indigo-200 bg-indigo-50 text-indigo-900"
            }`}
          >
            <span>{toast.message}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="text-xs font-semibold opacity-80 hover:opacity-100 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {dataState.dbError && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            <strong className="font-semibold">Supabase notice:</strong>{" "}
            {dataState.dbError}
          </div>
        )}

        {/* Section 1 — Escalated & Active Requests Queue */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex flex-col gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                Escalated &amp; Active Requests Queue
              </h2>
              <p className="mt-0.5 text-sm text-slate-500">
                Review escalated requests, check smart matches, force-assign
                faculty, or cancel requests.
              </p>
            </div>

            <div className="flex flex-wrap gap-1.5 rounded-xl bg-slate-100 p-1">
              {REQUEST_FILTERS.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setFilter(f.key)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                    filter === f.key
                      ? "bg-white text-indigo-700 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4">
            {dataState.loading ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-8 text-center text-sm text-slate-500">
                Loading substitution requests...
              </div>
            ) : filteredRequests.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center text-sm text-slate-500">
                No <strong>{filter}</strong> requests found.
              </div>
            ) : (
              <div className="space-y-3">
                {filteredRequests.map((req) => {
                  const tt = timetableMap.get(req.timetable_id);
                  const requester = userMap.get(req.requester_id);
                  const substitute = req.substitute_id
                    ? userMap.get(req.substitute_id)
                    : null;
                  const isLab = Number(req.duration) > 1;
                  const isActionable =
                    req.status === "escalated" || req.status === "pending";
                  const candidates = facultyList.filter(
                    (f) => f.id !== req.requester_id
                  );
                  const rankedHint = matchHints[req.id];
                  const selectedAssignee =
                    assignSelections[req.id] ||
                    rankedHint?.[0]?.id ||
                    candidates[0]?.id ||
                    "";

                  return (
                    <div
                      key={req.id}
                      className={`rounded-xl border p-4 ${
                        req.status === "escalated"
                          ? "border-rose-300 bg-rose-50/40"
                          : "border-slate-200 bg-white"
                      }`}
                    >
                      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase ${statusBadgeClass(
                                req.status
                              )}`}
                            >
                              {req.status}
                            </span>
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700 uppercase">
                              {req.mode}
                            </span>
                            {isLab && (
                              <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-800">
                                Lab &bull; {req.duration} hrs
                              </span>
                            )}
                            <span className="text-sm font-semibold text-slate-900">
                              {tt?.subject || "Scheduled Class"}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                            <span>
                              <strong>{getWeekdayFromIso(req.date)}</strong>,{" "}
                              {formatShortDate(req.date)}
                            </span>
                            <span>
                              {formatPeriodRange(
                                req.start_period,
                                req.duration
                              )}{" "}
                              ({formatPeriodTime(req.start_period)})
                            </span>
                            <span>{tt?.section || "—"}</span>
                            <span>{tt?.room || "TBD"}</span>
                            <span>
                              Requester:{" "}
                              <strong className="text-slate-800">
                                {requester?.name || "Faculty"}
                              </strong>
                            </span>
                            {substitute && (
                              <span>
                                Substitute:{" "}
                                <strong className="text-emerald-700">
                                  {substitute.name}
                                </strong>
                              </span>
                            )}
                          </div>

                          {req.handover_note && (
                            <p className="text-xs text-slate-600">
                              <span className="font-medium text-slate-700">
                                Handover note:
                              </span>{" "}
                              {req.handover_note}
                            </p>
                          )}
                        </div>

                        {isActionable && (
                          <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center">
                            <button
                              type="button"
                              disabled={matchingId === req.id}
                              onClick={() => handleLoadSmartMatch(req)}
                              className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100 disabled:opacity-60 whitespace-nowrap cursor-pointer"
                            >
                              {matchingId === req.id
                                ? "Checking..."
                                : "Rank Free"}
                            </button>

                            <select
                              value={selectedAssignee}
                              onChange={(e) =>
                                setAssignSelections((prev) => ({
                                  ...prev,
                                  [req.id]: e.target.value,
                                }))
                              }
                              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
                            >
                              {rankedHint && rankedHint.length > 0 && (
                                <optgroup label="Free & Ranked (via /api/match)">
                                  {rankedHint.map((m) => (
                                    <option key={m.id} value={m.id}>
                                      {m.name} — {m.score} pts (
                                      {m.credit_balance > 0
                                        ? `+${m.credit_balance}`
                                        : m.credit_balance}
                                      )
                                    </option>
                                  ))}
                                </optgroup>
                              )}
                              <optgroup label="All Department Faculty">
                                {candidates.map((f) => (
                                  <option key={f.id} value={f.id}>
                                    {f.name} (
                                    {Number(f.credit_balance) > 0
                                      ? `+${f.credit_balance}`
                                      : f.credit_balance}
                                    )
                                  </option>
                                ))}
                              </optgroup>
                            </select>

                            <button
                              type="button"
                              disabled={busyKey === `assign-${req.id}`}
                              onClick={() => handleForceAssign(req)}
                              className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700 disabled:opacity-60 whitespace-nowrap cursor-pointer"
                            >
                              {busyKey === `assign-${req.id}`
                                ? "Assigning..."
                                : "Assign Faculty"}
                            </button>

                            <button
                              type="button"
                              disabled={busyKey === `cancel-${req.id}`}
                              onClick={() => handleCancelRequest(req)}
                              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-60 whitespace-nowrap cursor-pointer"
                            >
                              {busyKey === `cancel-${req.id}`
                                ? "Cancelling..."
                                : "Cancel Request"}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Section 2 — Extended Leave Handler */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="border-b border-slate-100 pb-4">
            <h2 className="text-lg font-semibold text-slate-900">
              Extended Leave Handler
            </h2>
            <p className="mt-0.5 text-sm text-slate-500">
              Leaves escalated directly to HOD or spanning more than 7 days for
              date-range timetable overrides.
            </p>
          </div>

          <div className="mt-4">
            {dataState.loading ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-500">
                Loading extended leaves...
              </div>
            ) : extendedLeaves.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-500">
                No extended or escalated leaves pending review.
              </div>
            ) : (
              <div className="space-y-3">
                {extendedLeaves.map((leave) => {
                  const fac = userMap.get(leave.faculty_id);
                  const days = getInclusiveDays(
                    leave.start_date,
                    leave.end_date
                  );
                  const isOpen =
                    leave.status === "escalated" || leave.status === "pending";
                  const candidates = facultyList.filter(
                    (f) => f.id !== leave.faculty_id
                  );
                  const selectedCover =
                    leaveCoverSelections[leave.id] || candidates[0]?.id || "";

                  return (
                    <div
                      key={leave.id}
                      className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-slate-50/60 p-4 lg:flex-row lg:items-center lg:justify-between"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900">
                            {fac?.name || "Faculty"}
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${statusBadgeClass(
                              leave.status
                            )}`}
                          >
                            {leave.status}
                          </span>
                          <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-800">
                            {days} day{days === 1 ? "" : "s"}
                          </span>
                        </div>
                        <div className="text-xs text-slate-600">
                          {formatShortDate(leave.start_date)} &rarr;{" "}
                          {formatShortDate(leave.end_date)}
                        </div>
                        <p className="text-xs text-slate-700">
                          <span className="font-medium text-slate-500">
                            Reason:
                          </span>{" "}
                          {leave.reason || "No reason provided."}
                        </p>
                      </div>

                      {isOpen && (
                        <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center">
                          <select
                            value={selectedCover}
                            onChange={(e) =>
                              setLeaveCoverSelections((prev) => ({
                                ...prev,
                                [leave.id]: e.target.value,
                              }))
                            }
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
                          >
                            {candidates.map((f) => (
                              <option key={f.id} value={f.id}>
                                Cover: {f.name}
                              </option>
                            ))}
                          </select>

                          <button
                            type="button"
                            disabled={busyKey === `leave-approve-${leave.id}`}
                            onClick={() => handleApproveExtendedLeave(leave)}
                            className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap cursor-pointer"
                          >
                            {busyKey === `leave-approve-${leave.id}`
                              ? "Approving..."
                              : "Approve & Record Override"}
                          </button>

                          <button
                            type="button"
                            disabled={busyKey === `leave-reject-${leave.id}`}
                            onClick={() => handleRejectExtendedLeave(leave)}
                            className="rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-50 disabled:opacity-60 whitespace-nowrap cursor-pointer"
                          >
                            {busyKey === `leave-reject-${leave.id}`
                              ? "Closing..."
                              : "Reject / Close"}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Section 3 — Fairness & Credit Ledger Table */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="border-b border-slate-100 pb-4">
            <h2 className="text-lg font-semibold text-slate-900">
              Fairness &amp; Credit Ledger Table
            </h2>
            <p className="mt-0.5 text-sm text-slate-500">
              Department faculty sorted by{" "}
              <code className="rounded bg-slate-100 px-1 py-0.5 text-xs">
                credit_balance
              </code>{" "}
              (lowest / negative first so you can spot who owes swaps).
            </p>
          </div>

          {dataState.loading ? (
            <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-500">
              Loading department fairness table...
            </div>
          ) : facultyList.length === 0 ? (
            <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-500">
              No faculty records found.
            </div>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[680px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-semibold tracking-wider text-slate-500 uppercase">
                    <th className="py-2.5 pr-4">Name</th>
                    <th className="py-2.5 pr-4">Department</th>
                    <th className="py-2.5 pr-4">Subjects</th>
                    <th className="py-2.5 pr-4 text-center">Credit Balance</th>
                    <th className="py-2.5 text-right">Recent Activity</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {facultyList.map((fac) => {
                    const balance = Number(fac.credit_balance ?? 0);
                    const entries = ledgerByFaculty.get(fac.id) || [];
                    const isExpanded = Boolean(expandedFacultyIds[fac.id]);

                    return (
                      <tr key={fac.id} className="align-top">
                        <td className="py-3 pr-4">
                          <div className="font-semibold text-slate-900">
                            {fac.name}
                          </div>
                          <div className="text-xs text-slate-500">
                            {fac.email}
                          </div>
                        </td>
                        <td className="py-3 pr-4 text-slate-700">
                          {fac.department || "—"}
                        </td>
                        <td className="py-3 pr-4">
                          <div className="flex flex-wrap gap-1">
                            {(fac.subjects || []).map((subj) => (
                              <span
                                key={subj}
                                className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700"
                              >
                                {subj}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="py-3 pr-4 text-center">
                          <span
                            className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-bold ${creditBadgeClass(
                              balance
                            )}`}
                          >
                            {balance > 0 ? `+${balance}` : balance}
                          </span>
                        </td>
                        <td className="py-3 text-right">
                          {entries.length === 0 ? (
                            <span className="text-xs text-slate-400">
                              No ledger entries
                            </span>
                          ) : (
                            <div className="flex flex-col items-end gap-2">
                              <button
                                type="button"
                                onClick={() => toggleFacultyExpand(fac.id)}
                                className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                              >
                                {isExpanded
                                  ? "Hide history ▲"
                                  : `View ${entries.length} entr${
                                      entries.length === 1 ? "y" : "ies"
                                    } ▼`}
                              </button>
                              {isExpanded && (
                                <ul className="w-full max-w-xs space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-left text-xs">
                                  {entries.slice(0, 5).map((entry) => (
                                    <li
                                      key={entry.id}
                                      className="flex items-start justify-between gap-2"
                                    >
                                      <span className="text-slate-700">
                                        {entry.reason || "Adjustment"}{" "}
                                        <span className="text-[10px] text-slate-400">
                                          (
                                          {entry.created_at
                                            ? new Date(
                                                entry.created_at
                                              ).toLocaleDateString()
                                            : "—"}
                                          )
                                        </span>
                                      </span>
                                      <span
                                        className={`shrink-0 font-bold ${
                                          entry.change > 0
                                            ? "text-emerald-700"
                                            : entry.change < 0
                                              ? "text-rose-700"
                                              : "text-slate-600"
                                        }`}
                                      >
                                        {entry.change > 0
                                          ? `+${entry.change}`
                                          : entry.change}
                                      </span>
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
