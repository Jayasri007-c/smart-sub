"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabaseClient";

const ALL_PERIODS = [1, 2, 3, 4, 5, 6];

function toLocalISODate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatDisplayDate(dateStr) {
  const parts = String(dateStr).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return dateStr;
  const date = new Date(parts[0], parts[1] - 1, parts[2]);
  return date.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export default function AvailabilityManager({ facultyId }) {
  const [todayIso, setTodayIso] = useState("");
  const [date, setDate] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => {
      const iso = toLocalISODate(new Date());
      setTodayIso(iso);
      setDate((prev) => prev || iso);
    }, 0);
    return () => clearTimeout(timer);
  }, []);
  const [period, setPeriod] = useState("all");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [removingId, setRemovingId] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [state, setState] = useState({
    loading: true,
    rows: [],
  });

  const loadUnavailability = useCallback(async () => {
    if (!facultyId || !todayIso) return;
    try {
      const { data, error: fetchError } = await supabase
        .from("unavailability")
        .select("id, faculty_id, date, period, reason")
        .eq("faculty_id", facultyId)
        .gte("date", todayIso)
        .order("date", { ascending: true })
        .order("period", { ascending: true });

      if (fetchError) {
        setError(fetchError.message);
        setState((prev) => ({ ...prev, loading: false }));
        return;
      }

      setState({ loading: false, rows: data || [] });
    } catch {
      setError("Unable to load blocked-out periods from Supabase.");
      setState((prev) => ({ ...prev, loading: false }));
    }
  }, [facultyId, todayIso]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadUnavailability();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadUnavailability]);

  async function handleAddBlockOut(event) {
    event.preventDefault();
    if (!facultyId || !date) return;

    setSaving(true);
    setError("");
    setNotice("");

    const trimmedReason = reason.trim() || null;
    const targetPeriods = period === "all" ? ALL_PERIODS : [Number(period)];
    const payload = targetPeriods.map((p) => ({
      faculty_id: facultyId,
      date,
      period: p,
      reason: trimmedReason,
    }));

    try {
      const { error: upsertError } = await supabase
        .from("unavailability")
        .upsert(payload, { onConflict: "faculty_id,date,period" });

      if (upsertError) {
        setError(upsertError.message);
        return;
      }

      setReason("");
      setNotice(
        period === "all"
          ? `Marked unavailable for all day (P1–P6) on ${formatDisplayDate(date)}.`
          : `Marked unavailable for Period ${period} on ${formatDisplayDate(date)}.`
      );
      await loadUnavailability();
    } catch {
      setError("Failed to save unavailability. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  async function handleRemoveRow(rowId) {
    setRemovingId(rowId);
    setError("");
    setNotice("");

    try {
      const { error: deleteError } = await supabase
        .from("unavailability")
        .delete()
        .eq("id", rowId)
        .eq("faculty_id", facultyId);

      if (deleteError) {
        setError(deleteError.message);
        return;
      }

      setState((prev) => ({
        ...prev,
        rows: prev.rows.filter((r) => r.id !== rowId),
      }));
      setNotice("Removed block-out. You are marked available again for that slot.");
    } catch {
      setError("Failed to remove block-out row.");
    } finally {
      setRemovingId(null);
    }
  }

  async function handleRemoveDate(targetDate) {
    setRemovingId(`date-${targetDate}`);
    setError("");
    setNotice("");

    try {
      const { error: deleteError } = await supabase
        .from("unavailability")
        .delete()
        .eq("faculty_id", facultyId)
        .eq("date", targetDate);

      if (deleteError) {
        setError(deleteError.message);
        return;
      }

      setState((prev) => ({
        ...prev,
        rows: prev.rows.filter((r) => r.date !== targetDate),
      }));
      setNotice(`Cleared all block-outs for ${formatDisplayDate(targetDate)}.`);
    } catch {
      setError("Failed to clear block-outs for that date.");
    } finally {
      setRemovingId(null);
    }
  }

  // Group rows by date for cleaner display
  const groupedByDate = useMemo(() => {
    const map = new Map();
    for (const row of state.rows) {
      if (!map.has(row.date)) map.set(row.date, []);
      map.get(row.date).push(row);
    }
    return [...map.entries()];
  }, [state.rows]);

  return (
    <section
      id="availability-section"
      className="scroll-mt-20 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Availability Toggle &amp; Block-Out Calendar
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Default status is{" "}
            <span className="font-semibold text-emerald-700">Available</span>{" "}
            during all free periods (opt-out only). Block out dates or periods
            when you have meetings, grading, or reviews.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">
          <span className="h-2 w-2 rounded-full bg-emerald-500" />
          Opt-out Mode Active
        </span>
      </div>

      {/* Add Block-Out Form */}
      <form
        onSubmit={handleAddBlockOut}
        className="mt-5 grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-12 sm:items-end"
      >
        <div className="sm:col-span-3">
          <label
            htmlFor="unavail-date"
            className="block text-xs font-semibold tracking-wider text-slate-600 uppercase"
          >
            Date
          </label>
          <input
            id="unavail-date"
            type="date"
            required
            min={todayIso}
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
          />
        </div>

        <div className="sm:col-span-3">
          <label
            htmlFor="unavail-period"
            className="block text-xs font-semibold tracking-wider text-slate-600 uppercase"
          >
            Period
          </label>
          <select
            id="unavail-period"
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
          >
            <option value="all">All Day (Periods 1–6)</option>
            {ALL_PERIODS.map((p) => (
              <option key={p} value={String(p)}>
                Period {p} (P{p})
              </option>
            ))}
          </select>
        </div>

        <div className="sm:col-span-4">
          <label
            htmlFor="unavail-reason"
            className="block text-xs font-semibold tracking-wider text-slate-600 uppercase"
          >
            Reason <span className="font-normal text-slate-400">(optional)</span>
          </label>
          <input
            id="unavail-reason"
            type="text"
            maxLength={120}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g., Dept meeting, lab viva, grading"
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200"
          />
        </div>

        <div className="sm:col-span-2">
          <button
            type="submit"
            disabled={saving}
            className="w-full rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
          >
            {saving ? "Saving..." : "Mark Unavailable"}
          </button>
        </div>
      </form>

      {error && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      {notice && (
        <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      {/* Upcoming Blocked-Out Dates & Periods */}
      <div className="mt-6">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold tracking-wider text-slate-500 uppercase">
            Upcoming Block-Outs
          </h3>
          <span className="text-xs text-slate-500">
            {state.rows.length} blocked slot{state.rows.length === 1 ? "" : "s"}
          </span>
        </div>

        {state.loading ? (
          <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-500">
            Loading upcoming block-outs...
          </div>
        ) : groupedByDate.length === 0 ? (
          <div className="mt-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-500">
            No upcoming block-outs. You are marked{" "}
            <strong className="text-emerald-700">available</strong> for all free
            periods.
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            {groupedByDate.map(([blockDate, rows]) => {
              const isAllDay =
                ALL_PERIODS.every((p) => rows.some((r) => r.period === p));
              return (
                <div
                  key={blockDate}
                  className="rounded-xl border border-slate-200 bg-white p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900">
                        {formatDisplayDate(blockDate)}
                      </span>
                      {isAllDay && (
                        <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-800 uppercase">
                          All Day
                        </span>
                      )}
                    </div>
                    {rows.length > 1 && (
                      <button
                        type="button"
                        disabled={removingId === `date-${blockDate}`}
                        onClick={() => handleRemoveDate(blockDate)}
                        className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-60 cursor-pointer"
                      >
                        {removingId === `date-${blockDate}`
                          ? "Removing..."
                          : "Remove All"}
                      </button>
                    )}
                  </div>

                  <ul className="mt-2.5 divide-y divide-slate-100">
                    {rows.map((row) => (
                      <li
                        key={row.id}
                        className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                      >
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span className="inline-flex min-w-[44px] items-center justify-center rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
                            P{row.period}
                          </span>
                          <span className="text-slate-700">
                            {row.reason || "Marked unavailable"}
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={removingId === row.id}
                          onClick={() => handleRemoveRow(row.id)}
                          className="rounded-md border border-rose-200 bg-white px-2.5 py-1 text-xs font-medium text-rose-700 transition hover:bg-rose-50 disabled:opacity-60 cursor-pointer"
                        >
                          {removingId === row.id ? "Removing..." : "Remove"}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
