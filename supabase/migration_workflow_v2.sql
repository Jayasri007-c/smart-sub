-- ============================================================================
-- Automated Faculty Substitution & Smart Scheduling Engine (SVECW)
-- Workflow v2 Migration:
--   1. Faculty Reject Option (rejected_by UUID[], rejection_reasons JSONB)
--   2. Mandatory HOD Approval (status: 'pending_hod' + 'rejected')
--   3. 2-Hour Emergency Dual Routing (is_emergency BOOLEAN)
--
-- Safe to run multiple times (idempotent) in Supabase SQL Editor.
-- ============================================================================

-- ============================================================================
-- 1. Schema Alterations on public.substitution_requests
-- ============================================================================

ALTER TABLE public.substitution_requests
  ADD COLUMN IF NOT EXISTS rejected_by UUID[] NOT NULL DEFAULT '{}';

ALTER TABLE public.substitution_requests
  ADD COLUMN IF NOT EXISTS rejection_reasons JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.substitution_requests
  ADD COLUMN IF NOT EXISTS is_emergency BOOLEAN NOT NULL DEFAULT false;

-- Replace status CHECK constraint to include 'pending_hod' and 'rejected'
DO $$
DECLARE
  v_constraint RECORD;
BEGIN
  FOR v_constraint IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'substitution_requests'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%status%'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.substitution_requests DROP CONSTRAINT %I',
      v_constraint.conname
    );
  END LOOP;
END $$;

ALTER TABLE public.substitution_requests
  ADD CONSTRAINT substitution_requests_status_check
  CHECK (
    status IN (
      'pending',
      'pending_hod',
      'accepted',
      'escalated',
      'cancelled',
      'rejected'
    )
  );

-- Helpful index for HOD approval queue and emergency monitoring
CREATE INDEX IF NOT EXISTS idx_substitution_requests_pending_hod
  ON public.substitution_requests (status, is_emergency, date)
  WHERE status IN ('pending', 'pending_hod', 'escalated');

-- ============================================================================
-- 2. Atomic RPCs (SECURITY DEFINER, row-locked via FOR UPDATE)
-- ============================================================================

-- 2.1 claim_substitution: Faculty accepts -> moves to 'pending_hod'
--     (Does NOT modify student timetable or credit_ledger until HOD approves.)
CREATE OR REPLACE FUNCTION public.claim_substitution(
  p_request_id UUID,
  p_substitute_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req substitution_requests%ROWTYPE;
  v_sub_role TEXT;
  v_day_of_week TEXT;
  v_end_period INT;
BEGIN
  SELECT *
  INTO v_req
  FROM substitution_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Substitution request % not found.', p_request_id;
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'Request is no longer pending (current status: %).', v_req.status;
  END IF;

  IF v_req.requester_id = p_substitute_id THEN
    RAISE EXCEPTION 'You cannot claim your own substitution request.';
  END IF;

  IF v_req.rejected_by IS NOT NULL AND p_substitute_id = ANY(v_req.rejected_by) THEN
    RAISE EXCEPTION 'You have already rejected this request.';
  END IF;

  IF v_req.mode = 'swap' THEN
    RAISE EXCEPTION 'Mutual swap requests must be accepted using accept_mutual_swap.';
  END IF;

  IF v_req.mode = 'direct' AND v_req.substitute_id IS DISTINCT FROM p_substitute_id THEN
    RAISE EXCEPTION 'This direct request is assigned to another faculty member.';
  END IF;

  SELECT role
  INTO v_sub_role
  FROM users
  WHERE id = p_substitute_id;

  IF v_sub_role IS DISTINCT FROM 'faculty' THEN
    RAISE EXCEPTION 'Only faculty members can accept substitution requests.';
  END IF;

  v_day_of_week := trim(to_char(v_req.date, 'FMDay'));
  v_end_period := v_req.start_period + GREATEST(v_req.duration, 1) - 1;

  -- Re-verify substitute is not on approved/pending leave on this date
  IF EXISTS (
    SELECT 1
    FROM leaves l
    WHERE l.faculty_id = p_substitute_id
      AND l.status IN ('approved', 'pending')
      AND l.start_date <= v_req.date
      AND v_req.date <= l.end_date
  ) THEN
    RAISE EXCEPTION 'Substitute is on leave on %.', v_req.date;
  END IF;

  -- Re-verify substitute is not marked unavailable for any overlapping period
  IF EXISTS (
    SELECT 1
    FROM unavailability u
    WHERE u.faculty_id = p_substitute_id
      AND u.date = v_req.date
      AND u.period BETWEEN v_req.start_period AND v_end_period
  ) THEN
    RAISE EXCEPTION 'Substitute is marked unavailable during P%–P% on %.',
      v_req.start_period, v_end_period, v_req.date;
  END IF;

  -- Re-verify substitute has no timetable conflict on this weekday/period range
  IF EXISTS (
    SELECT 1
    FROM timetables t
    WHERE t.faculty_id = p_substitute_id
      AND t.day_of_week = v_day_of_week
      AND t.start_period <= v_end_period
      AND (t.start_period + GREATEST(t.duration, 1) - 1) >= v_req.start_period
  ) THEN
    RAISE EXCEPTION 'Substitute already has a scheduled class during P%–P% on %.',
      v_req.start_period, v_end_period, v_day_of_week;
  END IF;

  -- Prevent double-booking against both 'accepted' and 'pending_hod' holds
  IF EXISTS (
    SELECT 1
    FROM substitution_requests s
    WHERE s.id <> p_request_id
      AND s.substitute_id = p_substitute_id
      AND s.date = v_req.date
      AND s.status IN ('accepted', 'pending_hod')
      AND s.start_period <= v_end_period
      AND (s.start_period + GREATEST(s.duration, 1) - 1) >= v_req.start_period
  ) THEN
    RAISE EXCEPTION 'Substitute already has an accepted or pending-approval class during P%–P% on %.',
      v_req.start_period, v_end_period, v_req.date;
  END IF;

  -- Lock slot for mandatory HOD approval (no credit changes yet)
  UPDATE substitution_requests
  SET status = 'pending_hod',
      substitute_id = p_substitute_id,
      expires_at = NULL
  WHERE id = p_request_id;

  RETURN jsonb_build_object(
    'ok', true,
    'request_id', p_request_id,
    'status', 'pending_hod'
  );
END;
$$;

-- 2.2 accept_mutual_swap: Faculty accepts swap -> moves to 'pending_hod'
CREATE OR REPLACE FUNCTION public.accept_mutual_swap(
  p_request_id UUID,
  p_substitute_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req substitution_requests%ROWTYPE;
  v_swap_tt timetables%ROWTYPE;
  v_day_of_week TEXT;
  v_end_period INT;
  v_swap_end_period INT;
  v_swap_date DATE;
BEGIN
  SELECT *
  INTO v_req
  FROM substitution_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Substitution request % not found.', p_request_id;
  END IF;

  IF v_req.mode <> 'swap' THEN
    RAISE EXCEPTION 'Request % is not a mutual swap (mode: %).', p_request_id, v_req.mode;
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'Swap request is no longer pending (current status: %).', v_req.status;
  END IF;

  IF v_req.substitute_id IS DISTINCT FROM p_substitute_id THEN
    RAISE EXCEPTION 'This mutual swap request is not addressed to you.';
  END IF;

  IF v_req.swap_timetable_id IS NULL THEN
    RAISE EXCEPTION 'Swap request is missing swap_timetable_id.';
  END IF;

  SELECT *
  INTO v_swap_tt
  FROM timetables
  WHERE id = v_req.swap_timetable_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Swap timetable slot % not found.', v_req.swap_timetable_id;
  END IF;

  IF v_swap_tt.faculty_id <> p_substitute_id THEN
    RAISE EXCEPTION 'The swap timetable slot does not belong to the substitute faculty.';
  END IF;

  v_day_of_week := trim(to_char(v_req.date, 'FMDay'));
  v_end_period := v_req.start_period + GREATEST(v_req.duration, 1) - 1;
  v_swap_end_period := v_swap_tt.start_period + GREATEST(v_swap_tt.duration, 1) - 1;

  SELECT d::date
  INTO v_swap_date
  FROM generate_series(CURRENT_DATE, CURRENT_DATE + 6, INTERVAL '1 day') AS d
  WHERE trim(to_char(d, 'FMDay')) = v_swap_tt.day_of_week
  ORDER BY d
  LIMIT 1;

  -- Re-verify requester's original slot is not already held/accepted
  IF v_req.timetable_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM substitution_requests s
    WHERE s.id <> p_request_id
      AND s.timetable_id = v_req.timetable_id
      AND s.date = v_req.date
      AND s.status IN ('accepted', 'pending_hod')
      AND s.start_period <= v_end_period
      AND (s.start_period + GREATEST(s.duration, 1) - 1) >= v_req.start_period
  ) THEN
    RAISE EXCEPTION 'The requested class slot is already substituted or awaiting approval on %.', v_req.date;
  END IF;

  -- Re-verify substitute has no timetable conflict for requester's slot
  IF EXISTS (
    SELECT 1
    FROM timetables t
    WHERE t.faculty_id = p_substitute_id
      AND t.id <> v_req.swap_timetable_id
      AND t.day_of_week = v_day_of_week
      AND t.start_period <= v_end_period
      AND (t.start_period + GREATEST(t.duration, 1) - 1) >= v_req.start_period
  ) THEN
    RAISE EXCEPTION 'Substitute already has a class during P%–P% on %.',
      v_req.start_period, v_end_period, v_day_of_week;
  END IF;

  -- Re-verify offered swap slot has no conflicting held/accepted substitution
  IF v_swap_date IS NOT NULL AND EXISTS (
    SELECT 1
    FROM substitution_requests s
    WHERE s.id <> p_request_id
      AND s.timetable_id = v_req.swap_timetable_id
      AND s.date = v_swap_date
      AND s.status IN ('accepted', 'pending_hod')
      AND s.start_period <= v_swap_end_period
      AND (s.start_period + GREATEST(s.duration, 1) - 1) >= v_swap_tt.start_period
  ) THEN
    RAISE EXCEPTION 'The offered swap slot is already substituted or awaiting approval on %.', v_swap_date;
  END IF;

  -- Re-verify substitute is not already covering another held/accepted sub during Slot 1
  IF EXISTS (
    SELECT 1
    FROM substitution_requests s
    WHERE s.id <> p_request_id
      AND s.substitute_id = p_substitute_id
      AND s.date = v_req.date
      AND s.status IN ('accepted', 'pending_hod')
      AND s.start_period <= v_end_period
      AND (s.start_period + GREATEST(s.duration, 1) - 1) >= v_req.start_period
  ) THEN
    RAISE EXCEPTION 'Substitute already has an accepted or pending-approval class during P%–P% on %.',
      v_req.start_period, v_end_period, v_req.date;
  END IF;

  -- Move to pending_hod (credits stay neutral even after approval)
  UPDATE substitution_requests
  SET status = 'pending_hod',
      expires_at = NULL
  WHERE id = p_request_id;

  RETURN jsonb_build_object(
    'ok', true,
    'request_id', p_request_id,
    'status', 'pending_hod',
    'credits_changed', false
  );
END;
$$;

-- 2.3 reject_substitution: Faculty declines an incoming request
--     - Appends p_actor_id to rejected_by (deduplicated) + optional reason
--     - Direct request -> clears substitute_id, switches to 'broadcast' so
--       remaining eligible faculty (and HOD if urgent/escalated) can handle it
--     - Swap request -> clears substitute_id and escalates to HOD (pairwise swap)
--     - Broadcast / Emergency -> stays 'pending' for remaining suitable faculty
CREATE OR REPLACE FUNCTION public.reject_substitution(
  p_request_id UUID,
  p_actor_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req substitution_requests%ROWTYPE;
  v_new_rejected_by UUID[];
  v_new_reasons JSONB;
  v_trimmed_reason TEXT;
  v_next_status TEXT;
  v_next_mode TEXT;
  v_next_sub_id UUID;
BEGIN
  SELECT *
  INTO v_req
  FROM substitution_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Substitution request % not found.', p_request_id;
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'Only pending requests can be declined (current status: %).', v_req.status;
  END IF;

  IF v_req.requester_id = p_actor_id THEN
    RAISE EXCEPTION 'Requester cannot reject their own request.';
  END IF;

  IF v_req.mode IN ('direct', 'swap')
     AND v_req.substitute_id IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'This request is not addressed to you.';
  END IF;

  v_new_rejected_by := COALESCE(v_req.rejected_by, '{}'::uuid[]);
  IF NOT (p_actor_id = ANY(v_new_rejected_by)) THEN
    v_new_rejected_by := array_append(v_new_rejected_by, p_actor_id);
  END IF;

  v_trimmed_reason := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_new_reasons := COALESCE(v_req.rejection_reasons, '{}'::jsonb);
  IF v_trimmed_reason IS NOT NULL THEN
    v_new_reasons := v_new_reasons || jsonb_build_object(p_actor_id::text, v_trimmed_reason);
  END IF;

  v_next_status := v_req.status;
  v_next_mode := v_req.mode;
  v_next_sub_id := v_req.substitute_id;

  IF v_req.mode = 'direct' THEN
    -- Keep open for the rest of the suitable ranked faculty (and HOD monitoring)
    v_next_sub_id := NULL;
    v_next_mode := 'broadcast';
    v_next_status := 'pending';
  ELSIF v_req.mode = 'swap' THEN
    -- Pairwise swap cannot broadcast with someone else's swap_timetable_id -> escalate to HOD
    v_next_sub_id := NULL;
    v_next_status := 'escalated';
  END IF;

  UPDATE substitution_requests
  SET rejected_by = v_new_rejected_by,
      rejection_reasons = v_new_reasons,
      substitute_id = v_next_sub_id,
      mode = v_next_mode,
      status = v_next_status,
      expires_at = CASE WHEN v_req.mode IN ('direct', 'swap') THEN NULL ELSE v_req.expires_at END
  WHERE id = p_request_id;

  RETURN jsonb_build_object(
    'ok', true,
    'request_id', p_request_id,
    'status', v_next_status,
    'mode', v_next_mode,
    'action', CASE
      WHEN v_req.mode = 'direct' THEN 'rerouted_to_pool'
      WHEN v_req.mode = 'swap' THEN 'escalated_to_hod'
      ELSE 'hidden_for_faculty'
    END
  );
END;
$$;

-- 2.4 hod_approve_substitution: HOD final approval (or force-assign)
--     Sets status = 'accepted' and applies atomic credit_balance + credit_ledger
--     updates (+1 substitute, -1 requester; skipped for neutral mutual swaps).
CREATE OR REPLACE FUNCTION public.hod_approve_substitution(
  p_request_id UUID,
  p_hod_id UUID,
  p_override_substitute_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req substitution_requests%ROWTYPE;
  v_hod_role TEXT;
  v_sub_id UUID;
BEGIN
  SELECT role
  INTO v_hod_role
  FROM users
  WHERE id = p_hod_id;

  IF v_hod_role IS DISTINCT FROM 'hod' THEN
    RAISE EXCEPTION 'Only the HOD can approve substitution requests.';
  END IF;

  SELECT *
  INTO v_req
  FROM substitution_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Substitution request % not found.', p_request_id;
  END IF;

  IF v_req.status NOT IN ('pending_hod', 'pending', 'escalated') THEN
    RAISE EXCEPTION 'Request cannot be approved from status: %.', v_req.status;
  END IF;

  v_sub_id := COALESCE(p_override_substitute_id, v_req.substitute_id);
  IF v_sub_id IS NULL THEN
    RAISE EXCEPTION 'No substitute faculty assigned to approve.';
  END IF;

  IF v_sub_id = v_req.requester_id THEN
    RAISE EXCEPTION 'Requester cannot be assigned as their own substitute.';
  END IF;

  -- Lock both user rows in deterministic UUID order to prevent deadlocks
  PERFORM id
  FROM users
  WHERE id IN (v_req.requester_id, v_sub_id)
  ORDER BY id
  FOR UPDATE;

  UPDATE substitution_requests
  SET status = 'accepted',
      substitute_id = v_sub_id,
      expires_at = NULL
  WHERE id = p_request_id;

  IF v_req.mode <> 'swap' THEN
    UPDATE users
    SET credit_balance = credit_balance + 1
    WHERE id = v_sub_id;

    UPDATE users
    SET credit_balance = credit_balance - 1
    WHERE id = v_req.requester_id;

    INSERT INTO credit_ledger (faculty_id, change, reason, request_id)
    VALUES
      (
        v_sub_id,
        1,
        CASE
          WHEN p_override_substitute_id IS NOT NULL THEN 'HOD force-assigned substitution'
          ELSE 'Covered substitution (HOD approved)'
        END,
        p_request_id
      ),
      (
        v_req.requester_id,
        -1,
        CASE
          WHEN p_override_substitute_id IS NOT NULL THEN 'HOD force-assigned coverage'
          ELSE 'Requested substitution coverage (HOD approved)'
        END,
        p_request_id
      );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'request_id', p_request_id,
    'status', 'accepted',
    'substitute_id', v_sub_id,
    'credits_updated', (v_req.mode <> 'swap')
  );
END;
$$;

-- 2.5 hod_reject_substitution: HOD rejects a proposed substitute (reopen)
--     or permanently rejects/closes the request.
CREATE OR REPLACE FUNCTION public.hod_reject_substitution(
  p_request_id UUID,
  p_hod_id UUID,
  p_reopen BOOLEAN DEFAULT true,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req substitution_requests%ROWTYPE;
  v_hod_role TEXT;
  v_new_rejected_by UUID[];
  v_new_reasons JSONB;
  v_trimmed_reason TEXT;
BEGIN
  SELECT role
  INTO v_hod_role
  FROM users
  WHERE id = p_hod_id;

  IF v_hod_role IS DISTINCT FROM 'hod' THEN
    RAISE EXCEPTION 'Only the HOD can reject substitution requests.';
  END IF;

  SELECT *
  INTO v_req
  FROM substitution_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Substitution request % not found.', p_request_id;
  END IF;

  IF v_req.status NOT IN ('pending_hod', 'pending', 'escalated') THEN
    RAISE EXCEPTION 'Request cannot be rejected from status: %.', v_req.status;
  END IF;

  v_new_rejected_by := COALESCE(v_req.rejected_by, '{}'::uuid[]);
  IF v_req.substitute_id IS NOT NULL
     AND NOT (v_req.substitute_id = ANY(v_new_rejected_by)) THEN
    v_new_rejected_by := array_append(v_new_rejected_by, v_req.substitute_id);
  END IF;

  v_trimmed_reason := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_new_reasons := COALESCE(v_req.rejection_reasons, '{}'::jsonb);
  IF v_trimmed_reason IS NOT NULL THEN
    v_new_reasons := v_new_reasons || jsonb_build_object(p_hod_id::text, v_trimmed_reason);
  END IF;

  IF p_reopen THEN
    UPDATE substitution_requests
    SET substitute_id = NULL,
        rejected_by = v_new_rejected_by,
        rejection_reasons = v_new_reasons,
        mode = CASE WHEN mode = 'direct' THEN 'broadcast' ELSE mode END,
        status = 'pending',
        expires_at = NULL
    WHERE id = p_request_id;

    RETURN jsonb_build_object(
      'ok', true,
      'request_id', p_request_id,
      'status', 'pending',
      'action', 'reopened'
    );
  ELSE
    UPDATE substitution_requests
    SET rejected_by = v_new_rejected_by,
        rejection_reasons = v_new_reasons,
        status = 'rejected',
        expires_at = NULL
    WHERE id = p_request_id;

    RETURN jsonb_build_object(
      'ok', true,
      'request_id', p_request_id,
      'status', 'rejected',
      'action', 'rejected'
    );
  END IF;
END;
$$;

-- 2.6 withdraw_substitution: Works on both 'accepted' and 'pending_hod'
--     (Reverses credits ONLY if status was 'accepted' and mode <> 'swap'.)
CREATE OR REPLACE FUNCTION public.withdraw_substitution(
  p_request_id UUID,
  p_actor_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req substitution_requests%ROWTYPE;
  v_is_swap BOOLEAN;
  v_was_accepted BOOLEAN;
  v_prev_substitute_id UUID;
BEGIN
  SELECT *
  INTO v_req
  FROM substitution_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Substitution request % not found.', p_request_id;
  END IF;

  IF v_req.status NOT IN ('accepted', 'pending_hod') THEN
    RAISE EXCEPTION 'Only accepted or pending-approval substitutions can be withdrawn (current status: %).',
      v_req.status;
  END IF;

  IF p_actor_id <> v_req.requester_id
     AND p_actor_id IS DISTINCT FROM v_req.substitute_id THEN
    RAISE EXCEPTION 'Only the requester or assigned substitute can withdraw this request.';
  END IF;

  v_is_swap := (v_req.mode = 'swap');
  v_was_accepted := (v_req.status = 'accepted');
  v_prev_substitute_id := v_req.substitute_id;

  IF v_was_accepted AND NOT v_is_swap AND v_prev_substitute_id IS NOT NULL THEN
    PERFORM id
    FROM users
    WHERE id IN (v_req.requester_id, v_prev_substitute_id)
    ORDER BY id
    FOR UPDATE;
  END IF;

  IF p_actor_id = v_req.requester_id THEN
    UPDATE substitution_requests
    SET status = 'cancelled'
    WHERE id = p_request_id;

    IF v_was_accepted AND NOT v_is_swap AND v_prev_substitute_id IS NOT NULL THEN
      UPDATE users
      SET credit_balance = credit_balance + 1
      WHERE id = v_req.requester_id;

      UPDATE users
      SET credit_balance = credit_balance - 1
      WHERE id = v_prev_substitute_id;

      INSERT INTO credit_ledger (faculty_id, change, reason, request_id)
      VALUES
        (v_req.requester_id, 1, 'Reversal: requester withdrew substitution', p_request_id),
        (v_prev_substitute_id, -1, 'Reversal: requester withdrew substitution', p_request_id);
    END IF;

    RETURN jsonb_build_object(
      'ok', true,
      'request_id', p_request_id,
      'action', 'cancelled',
      'credits_reversed', (v_was_accepted AND NOT v_is_swap AND v_prev_substitute_id IS NOT NULL)
    );
  ELSE
    UPDATE substitution_requests
    SET substitute_id = NULL,
        mode = 'broadcast',
        status = 'pending',
        expires_at = NULL
    WHERE id = p_request_id;

    IF v_was_accepted AND NOT v_is_swap AND v_prev_substitute_id IS NOT NULL THEN
      UPDATE users
      SET credit_balance = credit_balance + 1
      WHERE id = v_req.requester_id;

      UPDATE users
      SET credit_balance = credit_balance - 1
      WHERE id = v_prev_substitute_id;

      INSERT INTO credit_ledger (faculty_id, change, reason, request_id)
      VALUES
        (v_req.requester_id, 1, 'Reversal: substitute backed out (re-broadcasted)', p_request_id),
        (v_prev_substitute_id, -1, 'Reversal: substitute backed out (re-broadcasted)', p_request_id);
    END IF;

    RETURN jsonb_build_object(
      'ok', true,
      'request_id', p_request_id,
      'action', 'rebroadcasted',
      'credits_reversed', (v_was_accepted AND NOT v_is_swap AND v_prev_substitute_id IS NOT NULL)
    );
  END IF;
END;
$$;

-- ============================================================================
-- 3. Function Grants & RLS Update for Emergency Dual Routing
-- ============================================================================

GRANT EXECUTE ON FUNCTION public.claim_substitution(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accept_mutual_swap(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reject_substitution(UUID, UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hod_approve_substitution(UUID, UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hod_reject_substitution(UUID, UUID, BOOLEAN, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.withdraw_substitution(UUID, UUID) TO authenticated, service_role;

DROP POLICY IF EXISTS "sub_requests_select_faculty" ON public.substitution_requests;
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
