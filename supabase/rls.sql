-- ============================================================================
-- Automated Faculty Substitution & Smart Scheduling Engine (SVECW)
-- Production Row-Level Security (RLS) Policies
-- Matches supabase/schema.sql and supabase/transactions.sql
-- ============================================================================

-- ============================================================================
-- 1. Auth Helper Functions (SECURITY DEFINER + STABLE)
--    Resolves the active user from public.users via auth.jwt() ->> 'email'
--    so predefined SVECW/Gmail accounts work cleanly even when auth.users.id
--    differs from public.users.id.
--    SECURITY DEFINER prevents recursive RLS evaluation on public.users.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.current_user_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.id
  FROM public.users u
  WHERE lower(u.email) = lower(auth.jwt() ->> 'email')
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.role
  FROM public.users u
  WHERE lower(u.email) = lower(auth.jwt() ->> 'email')
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.current_user_section()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.section
  FROM public.users u
  WHERE lower(u.email) = lower(auth.jwt() ->> 'email')
  LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION public.current_user_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_user_role() TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_user_section() TO authenticated;

-- ============================================================================
-- 2. Enable RLS & Grant Table Privileges (authenticated + service_role)
--    RLS policies govern rows for `authenticated`; `service_role` bypasses
--    RLS for server routes (/api/match, /api/escalate). `anon` stays blocked.
-- ============================================================================

GRANT USAGE ON SCHEMA public TO authenticated, service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE
    public.users,
    public.timetables,
    public.leaves,
    public.unavailability,
    public.substitution_requests,
    public.credit_ledger
  TO service_role, authenticated;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated, service_role;

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.timetables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.substitution_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leaves ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.unavailability ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_ledger ENABLE ROW LEVEL SECURITY;

-- ============================================================================
-- 3. Policies: public.users
--    - Users can read their own row
--    - Faculty and HOD can read all faculty rows (matching & display)
--    - HOD can read all rows (department console & stats)
--    - Only HOD can update rows / credit_balance directly
--      (claim_substitution / withdraw_substitution RPCs remain SECURITY DEFINER)
-- ============================================================================

DROP POLICY IF EXISTS "users_select_own" ON public.users;
DROP POLICY IF EXISTS "users_select_faculty_for_staff" ON public.users;
DROP POLICY IF EXISTS "users_select_all_for_hod" ON public.users;
DROP POLICY IF EXISTS "users_update_hod_only" ON public.users;

CREATE POLICY "users_select_own"
  ON public.users
  FOR SELECT
  TO authenticated
  USING (
    id = public.current_user_id()
    OR lower(email) = lower(auth.jwt() ->> 'email')
  );

CREATE POLICY "users_select_faculty_for_staff"
  ON public.users
  FOR SELECT
  TO authenticated
  USING (
    public.current_user_role() IN ('faculty', 'hod')
    AND role = 'faculty'
  );

CREATE POLICY "users_select_all_for_hod"
  ON public.users
  FOR SELECT
  TO authenticated
  USING (public.current_user_role() = 'hod');

CREATE POLICY "users_update_hod_only"
  ON public.users
  FOR UPDATE
  TO authenticated
  USING (public.current_user_role() = 'hod')
  WITH CHECK (public.current_user_role() = 'hod');

-- ============================================================================
-- 4. Policies: public.timetables
--    - Students can read rows only for their own section
--    - Faculty and HOD can read all rows
--    - HOD has full write access for future schedule management
-- ============================================================================

DROP POLICY IF EXISTS "timetables_select_student_section" ON public.timetables;
DROP POLICY IF EXISTS "timetables_select_staff" ON public.timetables;
DROP POLICY IF EXISTS "timetables_manage_hod" ON public.timetables;

CREATE POLICY "timetables_select_student_section"
  ON public.timetables
  FOR SELECT
  TO authenticated
  USING (
    public.current_user_role() = 'student'
    AND section = public.current_user_section()
  );

CREATE POLICY "timetables_select_staff"
  ON public.timetables
  FOR SELECT
  TO authenticated
  USING (public.current_user_role() IN ('faculty', 'hod'));

CREATE POLICY "timetables_manage_hod"
  ON public.timetables
  FOR ALL
  TO authenticated
  USING (public.current_user_role() = 'hod')
  WITH CHECK (public.current_user_role() = 'hod');

-- ============================================================================
-- 5. Policies: public.substitution_requests
--    - Students can read accepted rows only for their own section's timetables
--    - Faculty can read own requests, requests addressed to them, or broadcasts
--    - Faculty (and HOD) can insert requests only as themselves
--    - HOD has full read/update/delete access
--    (Faculty claim/swap/withdraw actions execute via SECURITY DEFINER RPCs)
-- ============================================================================

DROP POLICY IF EXISTS "sub_requests_select_student_accepted" ON public.substitution_requests;
DROP POLICY IF EXISTS "sub_requests_select_faculty" ON public.substitution_requests;
DROP POLICY IF EXISTS "sub_requests_insert_own" ON public.substitution_requests;
DROP POLICY IF EXISTS "sub_requests_select_hod" ON public.substitution_requests;
DROP POLICY IF EXISTS "sub_requests_update_hod" ON public.substitution_requests;
DROP POLICY IF EXISTS "sub_requests_delete_hod" ON public.substitution_requests;

CREATE POLICY "sub_requests_select_student_accepted"
  ON public.substitution_requests
  FOR SELECT
  TO authenticated
  USING (
    public.current_user_role() = 'student'
    AND status = 'accepted'
    AND EXISTS (
      SELECT 1
      FROM public.timetables t
      WHERE t.id = substitution_requests.timetable_id
        AND t.section = public.current_user_section()
    )
  );

CREATE POLICY "sub_requests_select_faculty"
  ON public.substitution_requests
  FOR SELECT
  TO authenticated
  USING (
    public.current_user_role() = 'faculty'
    AND (
      requester_id = public.current_user_id()
      OR substitute_id = public.current_user_id()
      OR mode = 'broadcast'
      OR (is_emergency = true AND status IN ('pending', 'pending_hod'))
    )
  );

CREATE POLICY "sub_requests_insert_own"
  ON public.substitution_requests
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.current_user_role() IN ('faculty', 'hod')
    AND requester_id = public.current_user_id()
  );

CREATE POLICY "sub_requests_select_hod"
  ON public.substitution_requests
  FOR SELECT
  TO authenticated
  USING (public.current_user_role() = 'hod');

CREATE POLICY "sub_requests_update_hod"
  ON public.substitution_requests
  FOR UPDATE
  TO authenticated
  USING (public.current_user_role() = 'hod')
  WITH CHECK (public.current_user_role() = 'hod');

CREATE POLICY "sub_requests_delete_hod"
  ON public.substitution_requests
  FOR DELETE
  TO authenticated
  USING (public.current_user_role() = 'hod');

-- ============================================================================
-- 6. Policies: public.unavailability
--    - Faculty can read/insert/update/delete only their own rows
--    - HOD and faculty matching engine can read all rows
-- ============================================================================

DROP POLICY IF EXISTS "unavailability_select_own" ON public.unavailability;
DROP POLICY IF EXISTS "unavailability_select_for_matching" ON public.unavailability;
DROP POLICY IF EXISTS "unavailability_insert_own" ON public.unavailability;
DROP POLICY IF EXISTS "unavailability_update_own" ON public.unavailability;
DROP POLICY IF EXISTS "unavailability_delete_own" ON public.unavailability;

CREATE POLICY "unavailability_select_own"
  ON public.unavailability
  FOR SELECT
  TO authenticated
  USING (faculty_id = public.current_user_id());

CREATE POLICY "unavailability_select_for_matching"
  ON public.unavailability
  FOR SELECT
  TO authenticated
  USING (public.current_user_role() IN ('faculty', 'hod'));

CREATE POLICY "unavailability_insert_own"
  ON public.unavailability
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.current_user_role() IN ('faculty', 'hod')
    AND faculty_id = public.current_user_id()
  );

CREATE POLICY "unavailability_update_own"
  ON public.unavailability
  FOR UPDATE
  TO authenticated
  USING (faculty_id = public.current_user_id())
  WITH CHECK (faculty_id = public.current_user_id());

CREATE POLICY "unavailability_delete_own"
  ON public.unavailability
  FOR DELETE
  TO authenticated
  USING (faculty_id = public.current_user_id());

-- ============================================================================
-- 7. Policies: public.leaves
--    - Faculty can read and insert only their own rows
--    - HOD can read and update all rows
--    (Note: if /api/match later needs to exclude other faculty on leave while
--     running under a faculty JWT, use a service-role client on the server or
--     a SECURITY DEFINER matching RPC.)
-- ============================================================================

DROP POLICY IF EXISTS "leaves_select_own" ON public.leaves;
DROP POLICY IF EXISTS "leaves_insert_own" ON public.leaves;
DROP POLICY IF EXISTS "leaves_select_hod" ON public.leaves;
DROP POLICY IF EXISTS "leaves_update_hod" ON public.leaves;

CREATE POLICY "leaves_select_own"
  ON public.leaves
  FOR SELECT
  TO authenticated
  USING (faculty_id = public.current_user_id());

CREATE POLICY "leaves_insert_own"
  ON public.leaves
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.current_user_role() IN ('faculty', 'hod')
    AND faculty_id = public.current_user_id()
  );

CREATE POLICY "leaves_select_hod"
  ON public.leaves
  FOR SELECT
  TO authenticated
  USING (public.current_user_role() = 'hod');

CREATE POLICY "leaves_update_hod"
  ON public.leaves
  FOR UPDATE
  TO authenticated
  USING (public.current_user_role() = 'hod')
  WITH CHECK (public.current_user_role() = 'hod');

-- ============================================================================
-- 8. Policies: public.credit_ledger
--    - Users can read their own ledger entries
--    - HOD can read all entries and insert audit rows during force-assign
--    (RPCs in transactions.sql remain SECURITY DEFINER)
-- ============================================================================

DROP POLICY IF EXISTS "credit_ledger_select_own" ON public.credit_ledger;
DROP POLICY IF EXISTS "credit_ledger_select_hod" ON public.credit_ledger;
DROP POLICY IF EXISTS "credit_ledger_insert_hod" ON public.credit_ledger;

CREATE POLICY "credit_ledger_select_own"
  ON public.credit_ledger
  FOR SELECT
  TO authenticated
  USING (faculty_id = public.current_user_id());

CREATE POLICY "credit_ledger_select_hod"
  ON public.credit_ledger
  FOR SELECT
  TO authenticated
  USING (public.current_user_role() = 'hod');

CREATE POLICY "credit_ledger_insert_hod"
  ON public.credit_ledger
  FOR INSERT
  TO authenticated
  WITH CHECK (public.current_user_role() = 'hod');
