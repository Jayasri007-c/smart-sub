# Architecture Specification

> Living specification for aligning all design and implementation tasks.

## Project

- **Name:** Automated Faculty Substitution & Smart Scheduling Engine (for SVECW)

## Roles

Only **3 roles** exist in the system (**NO separate admin role**):

- `hod` — acts as admin
- `faculty`
- `student`

## Tech Stack

- **Framework:** Next.js (App Router, JavaScript)
- **Styling:** Tailwind CSS
- **Backend / Data:** Supabase (PostgreSQL, Auth, Realtime)
- **Hosting:** Vercel
- **Scheduled Escalation:** cron-job.org (pings `/api/escalate` every 5-10 min)

## Core Tables

1. **`users`**
   - `id`, `name`, `email`, `role`, `department`, `subjects`, `section`, `reg_no`, `credit_balance` (default `0`)
2. **`timetables`**
   - `id`, `faculty_id`, `day_of_week`, `start_period`, `duration` (default `1`), `block_id`, `subject`, `section`, `room`
3. **`leaves`**
   - `id`, `faculty_id`, `start_date`, `end_date`, `reason`, `status`
4. **`unavailability`**
   - `id`, `faculty_id`, `date`, `period`, `reason`
5. **`substitution_requests`**
   - `id`, `leave_id`, `timetable_id`, `requester_id`, `substitute_id`, `date`, `start_period`, `duration`, `mode` (`direct` | `swap` | `broadcast`), `swap_timetable_id`, `status` (`pending` | `accepted` | `escalated` | `cancelled`), `handover_note`, `created_at`, `expires_at`
6. **`credit_ledger`**
   - `id`, `faculty_id`, `change`, `reason`, `request_id`, `created_at`

## Core Rules

- **2-hour cutoff rule before class:** Requests submitted under 2 hours before class start route straight to HOD.
- **Multi-period labs (`duration` > 1 / `block_id`):** Treated as one indivisible block first; if 0 faculty are free for all continuous hours, prompt to split into 1-hour slots or escalate to HOD.
- **Dynamic escalation timeout:** Escalate direct requests 2 hours after sending OR 90 minutes before class starts, whichever comes first.
- **Mutual swaps:** Re-verify both slots are still free before locking; credits stay neutral (`+1` / `-1` cancel out).
- **Withdraw / re-open:** Allowed up to 2 hours before class (reverses `credit_ledger` and restores/re-broadcasts).
- **Notification fatigue guardrails:** Strict filtering, grouped leave alerts, daily accept cap, and instant Realtime auto-dismiss.
