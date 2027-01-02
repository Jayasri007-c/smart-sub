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
  { key: "emergency", label: "Emergency" },
  { key: "escalated", label: "Escalated" },
  { key: "pending", label: "Pending" },
  { key: "accepted", label: "Accepted" },
  { key: "rejected", label: "Rejected" },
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
  if (status === "escalated" || status === "rejected") {
    return "border-rose-300 bg-rose-100 text-rose-800";
  }
  if (status === "pending_hod") {
    return "border-indigo-300 bg-indigo-100 text-indigo-800";
  }
  if (status === "pending") {
    return "border-amber-200 bg-amber-100 text-amber-800";
  }
  if (status === "accepted" || status === "approved") {
    return "border-emerald-200 bg-emerald-100 text-emerald-800";
  }
  return "border-slate-200 bg-slate-100 text-slate-600";
}

function formatStatusLabel(status) {
  if (status === "pending_hod") return "Pending HOD Approval";
  return status;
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
                "id, leave_id, timetable_id, requester_id, substitute_id, date, start_period, duration, mode, swap_timetable_id, status, is_emergency, rejected_by, rejection_reasons, handover_note, created_at, expires_at"
              )
              .order("is_emergency", { ascending: false })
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

  const {
    userMap,
    timetableMap,
    facultyList,
    ledgerByFaculty,
    extendedLeaves,
    pendingHodRequests,
    emergencyActiveRequests,
    filteredRequests,
    stats,
  } = useMemo(() => {
    const uMap = new Map(dataState.users.map((u) => [u.id, u]));
    const tMap = new Map(dataState.timetables.map((t) => [t.id, t]));

    const deptFilter = user?.department || "";
    const allFaculty = dataState.users.filter((u) => u.role === "faculty");
    const scopedFaculty = deptFilter
      ? allFaculty.filter((u) => u.department === deptFilter)
      : allFaculty;
    const finalFaculty = (scopedFaculty.length > 0 ? scopedFaculty : allFaculty)
      .slice()
      .sort((a, b) => {
        const diff =
          Number(a.credit_balance ?? 0) - Number(b.credit_balance ?? 0);
        if (diff !== 0) return diff;
        return String(a.name).localeCompare(String(b.name));
      });

    const ledgerMap = new Map();
    for (const row of dataState.ledger) {
      if (!ledgerMap.has(row.faculty_id)) ledgerMap.set(row.faculty_id, []);
      ledgerMap.get(row.faculty_id).push(row);
    }

    const extLeaves = dataState.leaves.filter(isExtendedLeaveRow);

    const pendingHod = dataState.requests
      .filter((r) => r.status === "pending_hod")
      .sort((a, b) => {
        const emDiff = (a.is_emergency ? 0 : 1) - (b.is_emergency ? 0 : 1);
        if (emDiff !== 0) return emDiff;
        return a.date.localeCompare(b.date);
      });

    const emergencyActive = dataState.requests.filter(
      (r) =>
        Boolean(r.is_emergency) &&
        (r.status === "pending" ||
          r.status === "pending_hod" ||
          r.status === "escalated")
    );

    const escalatedCount = dataState.requests.filter(
      (r) => r.status === "escalated"
    ).length;
    const acceptedCount = dataState.requests.filter(
      (r) => r.status === "accepted"
    ).length;

    let list = [];
    if (filter === "emergency") {
      list = emergencyActive;
    } else if (filter === "all") {
      list = [...dataState.requests].sort((a, b) => {
        const emDiff = (a.is_emergency ? 0 : 1) - (b.is_emergency ? 0 : 1);
        if (emDiff !== 0) return emDiff;
        const rank = (s) =>
          s === "pending_hod"
            ? 0
            : s === "escalated"
              ? 1
              : s === "pending"
                ? 2
                : s === "accepted"
                  ? 3
                  : 4;
        const rDiff = rank(a.status) - rank(b.status);
        if (rDiff !== 0) return rDiff;
        return a.date.localeCompare(b.date);
      });
    } else {
      list = dataState.requests.filter((r) => r.status === filter);
    }

    return {
      userMap: uMap,
      timetableMap: tMap,
      facultyList: finalFaculty,
      ledgerByFaculty: ledgerMap,
      extendedLeaves: extLeaves,
      pendingHodRequests: pendingHod,
      emergencyActiveRequests: emergencyActive,
      filteredRequests: list,
      stats: {
        pendingHod: pendingHod.length,
        emergency: emergencyActive.length,
        escalated: escalatedCount,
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

  async function handleHodApprove(req, overrideSubstituteId = null) {
    setBusyKey(
      overrideSubstituteId ? `assign-${req.id}` : `approve-${req.id}`
    );
    setToast(null);

    try {
      const { data, error } = await supabase.rpc("hod_approve_substitution", {
        p_request_id: req.id,
        p_hod_id: user.id,
        p_override_substitute_id: overrideSubstituteId || null,
      });

      if (error) {
        setToast({ type: "error", message: error.message });
        return;
      }

      const assignedName =
        userMap.get(data?.substitute_id || overrideSubstituteId || req.substitute_id)
          ?.name || "Faculty";

      setToast({
        type: "success",
        message: data?.credits_updated
          ? `Approved! ${assignedName} is now confirmed on live timetables and credits updated (+1/-1).`
          : `Approved! ${assignedName}'s mutual swap is now live on timetables (credits stay neutral).`,
      });
      await loadDashboard({ silent: true });
    } catch {
      setToast({
        type: "error",
        message: "Failed to approve substitution.",
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleHodReject(req, reopen) {
    setBusyKey(reopen ? `reopen-${req.id}` : `reject-${req.id}`);
    setToast(null);

    try {
      const { error } = await supabase.rpc("hod_reject_substitution", {
        p_request_id: req.id,
        p_hod_id: user.id,
        p_reopen: Boolean(reopen),
        p_reason: null,
      });

      if (error) {
        setToast({ type: "error", message: error.message });
        return;
      }

      setToast({
        type: "success",
        message: reopen
          ? "Rejected proposed substitute and reopened the request for other eligible faculty."
          : "Request rejected and closed.",
      });
      await loadDashboard({ silent: true });
    } catch {
      setToast({
        type: "error",
        message: "Failed to reject substitution request.",
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleForceAssign(req) {
    const candidates = facultyList.filter((f) => f.id !== req.requester_id);
    const rankedHint = matchHints[req.id];
    const chosenId =
      assignSelections[req.id] || rankedHint?.[0]?.id || candidates[0]?.id;

    if (!chosenId) {
      setToast({
        type: "error",
        message: "Select a faculty member to assign.",
      });
      return;
    }

    await handleHodApprove(req, chosenId);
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

  function renderRejectionInfo(req) {
    const rejectedList = Array.isArray(req.rejected_by) ? req.rejected_by : [];
    if (rejectedList.length === 0) return null;
    const reasons = req.rejection_reasons || {};

    return (
      <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] text-rose-800">
        {rejectedList.map((fid) => {
          const facName = userMap.get(fid)?.name || "Faculty";
          const reasonText = reasons[fid];
          return (
            <span
              key={fid}
              className="rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5"
            >
              Declined by <strong>{facName}</strong>
              {reasonText ? `: “${reasonText}”` : ""}
            </span>
          );
        })}
      </div>
    );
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
              HOD Console (Admin) &bull;{" "}
              {dataState.department || user?.department || "CSE"}
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
              Welcome, {user.name}
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Approve faculty acceptances, monitor emergency alerts, handle
              escalations, and audit swap credits.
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
        <section className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          <div className="rounded-2xl border border-indigo-200 bg-white p-4 shadow-sm">
            <p className="text-[11px] font-semibold tracking-wider text-indigo-600 uppercase">
              Pending Approval
            </p>
            <p className="mt-1.5 text-3xl font-bold text-indigo-700">
              {stats.pendingHod}
            </p>
          </div>
          <div className="rounded-2xl border border-rose-300 bg-rose-50/50 p-4 shadow-sm">
            <p className="text-[11px] font-semibold tracking-wider text-rose-700 uppercase">
              Emergency (&lt; 2h)
            </p>
            <p className="mt-1.5 text-3xl font-bold text-rose-700">
              {stats.emergency}
            </p>
          </div>
          <div className="rounded-2xl border border-amber-200 bg-white p-4 shadow-sm">
            <p className="text-[11px] font-semibold tracking-wider text-amber-600 uppercase">
              Escalated
            </p>
            <p className="mt-1.5 text-3xl font-bold text-amber-600">
              {stats.escalated}
            </p>
          </div>
          <div className="rounded-2xl border border-emerald-200 bg-white p-4 shadow-sm">
            <p className="text-[11px] font-semibold tracking-wider text-emerald-600 uppercase">
              Accepted
            </p>
            <p className="mt-1.5 text-3xl font-bold text-emerald-700">
              {stats.accepted}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-[11px] font-semibold tracking-wider text-slate-600 uppercase">
              Extended Leaves
            </p>
            <p className="mt-1.5 text-3xl font-bold text-slate-800">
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

        {/* Section 0 — Prominent Pending HOD Approval */}
        <section className="rounded-2xl border-2 border-indigo-200 bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-100 pb-4">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-bold text-slate-900">
                  Pending HOD Approval
                </h2>
                <span
                  className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-bold ${
                    pendingHodRequests.length > 0
                      ? "bg-indigo-600 text-white"
                      : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {pendingHodRequests.length}
                </span>
              </div>
              <p className="mt-0.5 text-sm text-slate-600">
                Student timetables and swap credits update <strong>only</strong>{" "}
                after you approve these faculty acceptances.
              </p>
            </div>
          </div>

          <div className="mt-4">
            {dataState.loading ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-500">
                Loading pending approvals...
              </div>
            ) : pendingHodRequests.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-500">
                No faculty acceptances waiting for HOD approval right now.
              </div>
            ) : (
              <div className="space-y-3">
                {pendingHodRequests.map((req) => {
                  const tt = timetableMap.get(req.timetable_id);
                  const requester = userMap.get(req.requester_id);
                  const proposedSub = req.substitute_id
                    ? userMap.get(req.substitute_id)
                    : null;
                  const isLab = Number(req.duration) > 1;
                  const isBusy =
                    busyKey === `approve-${req.id}` ||
                    busyKey === `reopen-${req.id}` ||
                    busyKey === `reject-${req.id}`;

                  return (
                    <div
                      key={req.id}
                      className={`rounded-xl border p-4 ${
                        req.is_emergency
                          ? "border-rose-300 bg-rose-50/50"
                          : "border-indigo-200 bg-indigo-50/40"
                      }`}
                    >
                      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            {req.is_emergency && (
                              <span className="rounded-full bg-rose-600 px-2.5 py-0.5 text-[10px] font-bold tracking-wide text-white uppercase">
                                Emergency
                              </span>
                            )}
                            <span
                              className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase ${statusBadgeClass(
                                req.status
                              )}`}
                            >
                              {formatStatusLabel(req.status)}
                            </span>
                            <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700 ring-1 ring-slate-200 uppercase">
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

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-700">
                            <span>
                              Requester:{" "}
                              <strong>{requester?.name || "Faculty"}</strong>
                            </span>
                            <span>
                              Proposed Substitute:{" "}
                              <strong className="text-emerald-700">
                                {proposedSub?.name || "—"}
                              </strong>
                            </span>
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
                          </div>

                          {req.handover_note && (
                            <p className="text-xs text-slate-600">
                              <span className="font-medium text-slate-700">
                                Handover note:
                              </span>{" "}
                              {req.handover_note}
                            </p>
                          )}

                          {renderRejectionInfo(req)}
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleHodApprove(req)}
                            className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
                          >
                            {busyKey === `approve-${req.id}`
                              ? "Approving..."
                              : "Approve"}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleHodReject(req, true)}
                            className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-semibold text-amber-800 transition hover:bg-amber-50 disabled:opacity-60 cursor-pointer"
                          >
                            {busyKey === `reopen-${req.id}`
                              ? "Reopening..."
                              : "Reject & Reopen"}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleHodReject(req, false)}
                            className="rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs font-semibold text-rose-700 transition hover:bg-rose-50 disabled:opacity-60 cursor-pointer"
                          >
                            {busyKey === `reject-${req.id}`
                              ? "Rejecting..."
                              : "Reject & Close"}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Section 1 — Escalated, Emergency & Active Requests Queue */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex flex-col gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                Requests Queue &amp; Emergency Monitor
              </h2>
              <p className="mt-0.5 text-sm text-slate-500">
                Monitor dual-routed emergencies, escalated slots, faculty
                declines, and force-assignments.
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
                      ? f.key === "emergency"
                        ? "bg-rose-600 text-white shadow-xs"
                        : "bg-white text-indigo-700 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {f.label}
                  {f.key === "emergency" && emergencyActiveRequests.length > 0
                    ? ` (${emergencyActiveRequests.length})`
                    : ""}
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
                    req.status === "escalated" ||
                    req.status === "pending" ||
                    req.status === "pending_hod";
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
                        req.is_emergency
                          ? "border-rose-300 bg-rose-50/50"
                          : req.status === "escalated"
                            ? "border-amber-300 bg-amber-50/40"
                            : "border-slate-200 bg-white"
                      }`}
                    >
                      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            {req.is_emergency && (
                              <span className="rounded-full bg-rose-600 px-2.5 py-0.5 text-[10px] font-bold tracking-wide text-white uppercase">
                                Emergency
                              </span>
                            )}
                            <span
                              className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase ${statusBadgeClass(
                                req.status
                              )}`}
                            >
                              {formatStatusLabel(req.status)}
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
                                {req.status === "pending_hod"
                                  ? "Proposed Sub:"
                                  : "Substitute:"}{" "}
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

                          {renderRejectionInfo(req)}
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
