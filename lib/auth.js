"use client";

import { useSyncExternalStore } from "react";
import { supabase } from "./supabaseClient";

export const SESSION_KEY = "smartsub_user";
const AUTH_EVENT = "smartsub-auth-change";

// Mirrors the 8 fixed-UUID SVECW seed users from supabase/schema.sql
export const SEED_USERS = [
  {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Dr. Lakshmi Narayana",
    email: "hod.cse@svecw.edu.in",
    role: "hod",
    department: "CSE",
    subjects: ["DBMS", "Compiler Design"],
    section: null,
    reg_no: null,
    credit_balance: 0,
  },
  {
    id: "00000000-0000-4000-8000-000000000011",
    name: "Dr. Anitha Reddy",
    email: "anitha.reddy@svecw.edu.in",
    role: "faculty",
    department: "CSE",
    subjects: ["DBMS", "Data Structures", "DBMS Lab"],
    section: null,
    reg_no: null,
    credit_balance: 2,
  },
  {
    id: "00000000-0000-4000-8000-000000000012",
    name: "Prof. Srinivas Rao",
    email: "srinivas.rao@svecw.edu.in",
    role: "faculty",
    department: "CSE",
    subjects: ["Operating Systems", "Computer Networks", "DBMS"],
    section: null,
    reg_no: null,
    credit_balance: 1,
  },
  {
    id: "00000000-0000-4000-8000-000000000013",
    name: "Ms. Padmavathi Devi",
    email: "padmavathi.devi@svecw.edu.in",
    role: "faculty",
    department: "CSE",
    subjects: ["Software Engineering", "Web Technologies", "DBMS Lab"],
    section: null,
    reg_no: null,
    credit_balance: 0,
  },
  {
    id: "00000000-0000-4000-8000-000000000014",
    name: "Mr. Karthik Varma",
    email: "karthik.varma@svecw.edu.in",
    role: "faculty",
    department: "CSE",
    subjects: [
      "Data Structures",
      "Design & Analysis of Algorithms",
      "Operating Systems",
    ],
    section: null,
    reg_no: null,
    credit_balance: -1,
  },
  {
    id: "00000000-0000-4000-8000-000000000015",
    name: "Ms. Kavitha Kumari",
    email: "kavitha.kumari@svecw.edu.in",
    role: "faculty",
    department: "CSE",
    subjects: ["Computer Networks", "Discrete Mathematics", "Web Technologies"],
    section: null,
    reg_no: null,
    credit_balance: 0,
  },
  {
    id: "00000000-0000-4000-8000-000000000021",
    name: "Harika Mandava",
    email: "24b01a0501@svecw.edu.in",
    role: "student",
    department: "CSE",
    subjects: null,
    section: "2nd Year CSE-A",
    reg_no: "24B01A0501",
    credit_balance: 0,
  },
  {
    id: "00000000-0000-4000-8000-000000000022",
    name: "Meghana Polisetty",
    email: "24b01a0565@svecw.edu.in",
    role: "student",
    department: "CSE",
    subjects: null,
    section: "2nd Year CSE-B",
    reg_no: "24B01A0565",
    credit_balance: 0,
  },
];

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
    // Ignore sign-out errors when running in demo seed mode without an Auth session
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
 * Returns:
 * - `undefined` while hydrating on the client
 * - `null` when signed out
 * - user object when signed in
 */
export function useSessionUser() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
