-- ============================================================================
-- Automated Faculty Substitution & Smart Scheduling Engine (SVECW)
-- Database Schema, Seed Data, and Realtime Configuration
-- Matches ARCHITECTURE.md
-- ============================================================================

-- Ensure UUID generation is available
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ============================================================================
-- 1. Core Tables
-- ============================================================================

-- 1.1 users (roles: hod | faculty | student; NO separate admin role)
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('hod', 'faculty', 'student')),
  department TEXT,
  subjects TEXT[],
  section TEXT,
  reg_no TEXT,
  credit_balance INT NOT NULL DEFAULT 0
);

-- 1.2 timetables (multi-period labs use duration > 1 and a shared block_id)
CREATE TABLE IF NOT EXISTS timetables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  faculty_id UUID REFERENCES users(id) ON DELETE CASCADE,
  day_of_week TEXT NOT NULL CHECK (
    day_of_week IN ('Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday')
  ),
  start_period INT NOT NULL CHECK (start_period BETWEEN 1 AND 8),
  duration INT NOT NULL DEFAULT 1 CHECK (duration >= 1),
  block_id TEXT,
  subject TEXT NOT NULL,
  section TEXT NOT NULL,
  room TEXT
);

-- 1.3 leaves
CREATE TABLE IF NOT EXISTS leaves (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  faculty_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  CHECK (end_date >= start_date)
);

-- 1.4 unavailability
CREATE TABLE IF NOT EXISTS unavailability (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  faculty_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  period INT NOT NULL CHECK (period BETWEEN 1 AND 8),
  reason TEXT,
  UNIQUE (faculty_id, date, period)
);

-- 1.5 substitution_requests
CREATE TABLE IF NOT EXISTS substitution_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  leave_id UUID REFERENCES leaves(id) ON DELETE SET NULL,
  timetable_id UUID REFERENCES timetables(id) ON DELETE SET NULL,
  requester_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  substitute_id UUID REFERENCES users(id) ON DELETE SET NULL,
  date DATE NOT NULL,
  start_period INT NOT NULL CHECK (start_period BETWEEN 1 AND 8),
  duration INT NOT NULL DEFAULT 1 CHECK (duration >= 1),
  mode TEXT NOT NULL CHECK (mode IN ('direct', 'swap', 'broadcast')),
  swap_timetable_id UUID REFERENCES timetables(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN (
      'pending',
      'pending_hod',
      'accepted',
      'escalated',
      'cancelled',
      'rejected'
    )
  ),
  is_emergency BOOLEAN NOT NULL DEFAULT false,
  rejected_by UUID[] NOT NULL DEFAULT '{}',
  rejection_reasons JSONB NOT NULL DEFAULT '{}'::jsonb,
  handover_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ
);

-- 1.6 credit_ledger
CREATE TABLE IF NOT EXISTS credit_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  faculty_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  change INT NOT NULL,
  reason TEXT,
  request_id UUID REFERENCES substitution_requests(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Helpful indexes for scheduling, escalation cron, and Realtime views
CREATE INDEX IF NOT EXISTS idx_timetables_faculty_day
  ON timetables (faculty_id, day_of_week);
CREATE INDEX IF NOT EXISTS idx_substitution_requests_status_date
  ON substitution_requests (status, date);
CREATE INDEX IF NOT EXISTS idx_substitution_requests_pending_expires
  ON substitution_requests (expires_at)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_credit_ledger_faculty
  ON credit_ledger (faculty_id);

-- ============================================================================
-- 2. Realistic SVECW Seed Data (Fixed UUIDs for repeatable FK alignment)
-- ============================================================================

-- Users: 1 HOD, 5 CSE Faculty, 2 CSE Students
INSERT INTO users (id, name, email, role, department, subjects, section, reg_no, credit_balance)
VALUES
  -- HOD (acts as admin)
  (
    '00000000-0000-4000-8000-000000000001',
    'Dr. Lakshmi Narayana',
    'hodcsetrial@gmail.com',
    'hod',
    'CSE',
    ARRAY['DBMS', 'Compiler Design'],
    NULL,
    NULL,
    0
  ),
  -- Faculty (5 CSE faculty members with varied subjects and credit balances)
  (
    '00000000-0000-4000-8000-000000000011',
    'Dr. Anitha Reddy',
    'anitha.csetrial@gmail.com',
    'faculty',
    'CSE',
    ARRAY['DBMS', 'Data Structures', 'DBMS Lab'],
    NULL,
    NULL,
    2
  ),
  (
    '00000000-0000-4000-8000-000000000012',
    'Prof. Srinivas Rao',
    'srinivas.csetrial@gmail.com',
    'faculty',
    'CSE',
    ARRAY['Operating Systems', 'Computer Networks', 'DBMS'],
    NULL,
    NULL,
    1
  ),
  (
    '00000000-0000-4000-8000-000000000013',
    'Ms. Padmavathi Devi',
    'padmavathi.demo@svecw.edu.in',
    'faculty',
    'CSE',
    ARRAY['Software Engineering', 'Web Technologies', 'DBMS Lab'],
    NULL,
    NULL,
    0
  ),
  (
    '00000000-0000-4000-8000-000000000014',
    'Mr. Karthik Varma',
    'karthik.csetrial@gmail.com',
    'faculty',
    'CSE',
    ARRAY['Data Structures', 'Design & Analysis of Algorithms', 'Operating Systems'],
    NULL,
    NULL,
    -1
  ),
  (
    '00000000-0000-4000-8000-000000000015',
    'Dr. Ramesh Babu',
    'ramesh.demo@svecw.edu.in',
    'faculty',
    'CSE',
    ARRAY['Computer Networks', 'Discrete Mathematics', 'Web Technologies'],
    NULL,
    NULL,
    0
  ),
  -- Students (2nd Year CSE-A)
  (
    '00000000-0000-4000-8000-000000000021',
    'Student 24B01A05F2',
    '24b01a05f2@svecw.edu.in',
    'student',
    'CSE',
    NULL,
    '2nd Year CSE-A',
    '24B01A05F2',
    0
  ),
  (
    '00000000-0000-4000-8000-000000000022',
    'Student 24B01A05F3',
    '24b01a05f3@svecw.edu.in',
    'student',
    'CSE',
    NULL,
    '2nd Year CSE-A',
    '24B01A05F3',
    0
  )
ON CONFLICT (id) DO NOTHING;

-- Weekly Timetables: Monday–Friday, Periods 1–6 (no faculty or section conflicts)
-- Includes two 3-hour continuous DBMS Lab blocks (duration = 3, block_id set):
--   1) Tuesday P4–P6 (2nd Year CSE-A, Dr. Anitha Reddy): Ms. Padmavathi Devi is free all 3 hours
--      -> tests indivisible block substitution.
--   2) Thursday P4–P6 (2nd Year CSE-B, Ms. Padmavathi Devi): no single other faculty is free
--      for all 3 continuous hours (F1 busy P4, F2 & F5 busy P5, F4 busy P6), while each
--      individual 1-hour slot has free faculty -> tests split/escalate fallback.
INSERT INTO timetables (id, faculty_id, day_of_week, start_period, duration, block_id, subject, section, room)
VALUES
  -- ========================= MONDAY =========================
  ('10000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000011', 'Monday', 1, 1, NULL, 'DBMS', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000102', '00000000-0000-4000-8000-000000000012', 'Monday', 1, 1, NULL, 'Operating Systems', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000103', '00000000-0000-4000-8000-000000000013', 'Monday', 2, 1, NULL, 'Software Engineering', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000104', '00000000-0000-4000-8000-000000000014', 'Monday', 2, 1, NULL, 'Data Structures', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000105', '00000000-0000-4000-8000-000000000015', 'Monday', 3, 1, NULL, 'Computer Networks', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000106', '00000000-0000-4000-8000-000000000011', 'Monday', 3, 1, NULL, 'Data Structures', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000107', '00000000-0000-4000-8000-000000000014', 'Monday', 4, 1, NULL, 'Design & Analysis of Algorithms', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000108', '00000000-0000-4000-8000-000000000015', 'Monday', 4, 1, NULL, 'Discrete Mathematics', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000109', '00000000-0000-4000-8000-000000000012', 'Monday', 5, 1, NULL, 'Computer Networks', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000110', '00000000-0000-4000-8000-000000000013', 'Monday', 5, 1, NULL, 'Web Technologies', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000111', '00000000-0000-4000-8000-000000000015', 'Monday', 6, 1, NULL, 'Discrete Mathematics', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000112', '00000000-0000-4000-8000-000000000012', 'Monday', 6, 1, NULL, 'DBMS', '2nd Year CSE-B', 'C-202'),

  -- ========================= TUESDAY ========================
  ('10000000-0000-4000-8000-000000000201', '00000000-0000-4000-8000-000000000012', 'Tuesday', 1, 1, NULL, 'Operating Systems', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000202', '00000000-0000-4000-8000-000000000013', 'Tuesday', 1, 1, NULL, 'Software Engineering', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000203', '00000000-0000-4000-8000-000000000011', 'Tuesday', 2, 1, NULL, 'DBMS', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000204', '00000000-0000-4000-8000-000000000015', 'Tuesday', 2, 1, NULL, 'Computer Networks', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000205', '00000000-0000-4000-8000-000000000014', 'Tuesday', 3, 1, NULL, 'Data Structures', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000206', '00000000-0000-4000-8000-000000000011', 'Tuesday', 3, 1, NULL, 'DBMS', '2nd Year CSE-B', 'C-202'),
  -- 3-hour continuous DBMS Lab block (Ms. Padmavathi Devi is free P4–P6)
  ('10000000-0000-4000-8000-000000000207', '00000000-0000-4000-8000-000000000011', 'Tuesday', 4, 3, 'LAB-DBMS-CSEA-TUE', 'DBMS Lab', '2nd Year CSE-A', 'CSE Lab-1'),
  ('10000000-0000-4000-8000-000000000208', '00000000-0000-4000-8000-000000000012', 'Tuesday', 4, 1, NULL, 'Computer Networks', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000209', '00000000-0000-4000-8000-000000000014', 'Tuesday', 5, 1, NULL, 'Operating Systems', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000210', '00000000-0000-4000-8000-000000000015', 'Tuesday', 6, 1, NULL, 'Web Technologies', '2nd Year CSE-B', 'C-202'),

  -- ======================== WEDNESDAY =======================
  ('10000000-0000-4000-8000-000000000301', '00000000-0000-4000-8000-000000000013', 'Wednesday', 1, 1, NULL, 'Web Technologies', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000302', '00000000-0000-4000-8000-000000000014', 'Wednesday', 1, 1, NULL, 'Design & Analysis of Algorithms', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000303', '00000000-0000-4000-8000-000000000015', 'Wednesday', 2, 1, NULL, 'Computer Networks', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000304', '00000000-0000-4000-8000-000000000012', 'Wednesday', 2, 1, NULL, 'Operating Systems', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000305', '00000000-0000-4000-8000-000000000012', 'Wednesday', 3, 1, NULL, 'DBMS', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000306', '00000000-0000-4000-8000-000000000013', 'Wednesday', 3, 1, NULL, 'Software Engineering', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000307', '00000000-0000-4000-8000-000000000011', 'Wednesday', 4, 1, NULL, 'Data Structures', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000308', '00000000-0000-4000-8000-000000000015', 'Wednesday', 4, 1, NULL, 'Discrete Mathematics', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000309', '00000000-0000-4000-8000-000000000014', 'Wednesday', 5, 1, NULL, 'Design & Analysis of Algorithms', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000310', '00000000-0000-4000-8000-000000000011', 'Wednesday', 5, 1, NULL, 'DBMS', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000311', '00000000-0000-4000-8000-000000000013', 'Wednesday', 6, 1, NULL, 'Software Engineering', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000312', '00000000-0000-4000-8000-000000000014', 'Wednesday', 6, 1, NULL, 'Data Structures', '2nd Year CSE-B', 'C-202'),

  -- ========================= THURSDAY =======================
  ('10000000-0000-4000-8000-000000000401', '00000000-0000-4000-8000-000000000014', 'Thursday', 1, 1, NULL, 'Data Structures', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000402', '00000000-0000-4000-8000-000000000015', 'Thursday', 1, 1, NULL, 'Web Technologies', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000403', '00000000-0000-4000-8000-000000000012', 'Thursday', 2, 1, NULL, 'Operating Systems', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000404', '00000000-0000-4000-8000-000000000011', 'Thursday', 2, 1, NULL, 'Data Structures', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000405', '00000000-0000-4000-8000-000000000015', 'Thursday', 3, 1, NULL, 'Discrete Mathematics', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000406', '00000000-0000-4000-8000-000000000014', 'Thursday', 3, 1, NULL, 'Operating Systems', '2nd Year CSE-B', 'C-202'),
  -- 3-hour continuous DBMS Lab block (0 other faculty free all 3 continuous hours)
  ('10000000-0000-4000-8000-000000000407', '00000000-0000-4000-8000-000000000013', 'Thursday', 4, 3, 'LAB-DBMS-CSEB-THU', 'DBMS Lab', '2nd Year CSE-B', 'CSE Lab-2'),
  ('10000000-0000-4000-8000-000000000408', '00000000-0000-4000-8000-000000000011', 'Thursday', 4, 1, NULL, 'DBMS', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000409', '00000000-0000-4000-8000-000000000012', 'Thursday', 5, 1, NULL, 'Computer Networks', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000410', '00000000-0000-4000-8000-000000000015', 'Thursday', 5, 1, NULL, 'Discrete Mathematics', '3rd Year CSE-A', 'C-301'),
  ('10000000-0000-4000-8000-000000000411', '00000000-0000-4000-8000-000000000014', 'Thursday', 6, 1, NULL, 'Design & Analysis of Algorithms', '2nd Year CSE-A', 'C-201'),

  -- ========================= FRIDAY =========================
  ('10000000-0000-4000-8000-000000000501', '00000000-0000-4000-8000-000000000011', 'Friday', 1, 1, NULL, 'DBMS', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000502', '00000000-0000-4000-8000-000000000012', 'Friday', 1, 1, NULL, 'Computer Networks', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000503', '00000000-0000-4000-8000-000000000013', 'Friday', 2, 1, NULL, 'Software Engineering', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000504', '00000000-0000-4000-8000-000000000014', 'Friday', 2, 1, NULL, 'Design & Analysis of Algorithms', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000505', '00000000-0000-4000-8000-000000000012', 'Friday', 3, 1, NULL, 'Operating Systems', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000506', '00000000-0000-4000-8000-000000000013', 'Friday', 3, 1, NULL, 'Web Technologies', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000507', '00000000-0000-4000-8000-000000000015', 'Friday', 4, 1, NULL, 'Computer Networks', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000508', '00000000-0000-4000-8000-000000000011', 'Friday', 4, 1, NULL, 'DBMS', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000509', '00000000-0000-4000-8000-000000000014', 'Friday', 5, 1, NULL, 'Data Structures', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000510', '00000000-0000-4000-8000-000000000015', 'Friday', 5, 1, NULL, 'Discrete Mathematics', '2nd Year CSE-B', 'C-202'),
  ('10000000-0000-4000-8000-000000000511', '00000000-0000-4000-8000-000000000013', 'Friday', 6, 1, NULL, 'Web Technologies', '2nd Year CSE-A', 'C-201'),
  ('10000000-0000-4000-8000-000000000512', '00000000-0000-4000-8000-000000000012', 'Friday', 6, 1, NULL, 'Operating Systems', '2nd Year CSE-B', 'C-202')
ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- 3. Enable Supabase Realtime on substitution_requests and timetables
-- ============================================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'substitution_requests'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE substitution_requests;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'timetables'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE timetables;
  END IF;
END $$;
