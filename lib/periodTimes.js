/**
 * Shared SVECW Period Start Times & Cutoff / Escalation Timeout Helpers.
 * Matches ARCHITECTURE.md:
 * - 2-hour cutoff rule before class (under 2 hours routes straight to HOD).
 * - Dynamic escalation timeout: min(now + 2 hours, classStartTime - 90 minutes).
 */

export const PERIOD_START_TIMES = {
  1: "09:00",
  2: "10:00",
  3: "11:00",
  4: "13:00",
  5: "14:00",
  6: "15:00",
};

export function formatPeriodTime(period) {
  const timeStr = PERIOD_START_TIMES[Number(period)];
  if (!timeStr) return "";
  const [hours, minutes] = timeStr.split(":").map(Number);
  const suffix = hours >= 12 ? "PM" : "AM";
  const h12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${h12}:${String(minutes).padStart(2, "0")} ${suffix}`;
}

export function formatPeriodRange(startPeriod, duration = 1) {
  const start = Number(startPeriod);
  const dur = Math.max(1, Number(duration) || 1);
  if (dur === 1) return `P${start}`;
  return `P${start}–P${start + dur - 1}`;
}

export function getClassStartDateTime(dateStr, startPeriod) {
  if (!dateStr) return null;
  const parts = String(dateStr).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  const timeStr = PERIOD_START_TIMES[Number(startPeriod)] || "09:00";
  const [hours, minutes] = timeStr.split(":").map(Number);
  return new Date(parts[0], parts[1] - 1, parts[2], hours, minutes, 0, 0);
}

export function checkTwoHourCutoff(dateStr, startPeriod, now = new Date()) {
  const classStart = getClassStartDateTime(dateStr, startPeriod);
  if (!classStart) {
    return { isEmergency: false, minutesUntilStart: null, classStart: null };
  }
  const diffMs = classStart.getTime() - now.getTime();
  const minutesUntilStart = Math.round(diffMs / 60000);
  return {
    isEmergency: minutesUntilStart < 120,
    minutesUntilStart,
    classStart,
  };
}

/**
 * Dynamic escalation timeout:
 * min(now + 2 hours, classStartTime - 90 minutes)
 */
export function computeDynamicExpiry(dateStr, startPeriod, now = new Date()) {
  const twoHoursLater = new Date(now.getTime() + 2 * 60 * 60 * 1000);
  const classStart = getClassStartDateTime(dateStr, startPeriod);
  if (!classStart) return twoHoursLater.toISOString();
  const ninetyMinBefore = new Date(classStart.getTime() - 90 * 60 * 1000);
  const chosen =
    twoHoursLater.getTime() <= ninetyMinBefore.getTime()
      ? twoHoursLater
      : ninetyMinBefore;
  return chosen.toISOString();
}

export function formatShortDate(dateStr) {
  if (!dateStr) return "—";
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

export function toLocalISODate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
