-- ============================================================================
-- Automated Faculty Substitution & Smart Scheduling Engine (SVECW)
-- Predefined Account Sync: public.users + auth.users + auth.identities
--
-- CREDENTIALS (auto-confirmed, ready for supabase.auth.signInWithPassword):
--   HOD
--     hodcsetrial@gmail.com        | hodcse@123     | Dr. Lakshmi Narayana (CSE)
--   Faculty
--     anitha.csetrial@gmail.com    | anitha@123     | Dr. Anitha Reddy (CSE)
--     srinivas.csetrial@gmail.com  | srinivas@123   | Prof. Srinivas Rao (CSE)
--     karthik.csetrial@gmail.com   | karthik@123    | Mr. Karthik Varma (CSE)
--     padmavathi.demo@svecw.edu.in | padmavathi@123 | Ms. Padmavathi Devi (CSE)
--     ramesh.demo@svecw.edu.in     | ramesh@123     | Dr. Ramesh Babu (CSE)
--   Students
--     24b01a05f2@svecw.edu.in      | 24b01a05f2     | Student 24B01A05F2 (2nd Year CSE-A)
--     24b01a05f3@svecw.edu.in      | 24b01a05f3     | Student 24B01A05F3 (2nd Year CSE-A)
--
-- Safe to re-run (idempotent). Preserves all public.users UUIDs so timetables
-- and foreign keys stay completely intact.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Sync public.users rows by fixed UUID so existing timetables/FKs stay intact
INSERT INTO public.users (
  id, name, email, role, department, subjects, section, reg_no, credit_balance
)
VALUES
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
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  email = EXCLUDED.email,
  role = EXCLUDED.role,
  department = EXCLUDED.department,
  subjects = EXCLUDED.subjects,
  section = EXCLUDED.section,
  reg_no = EXCLUDED.reg_no;

-- 2. Auto-confirm matching accounts in auth.users and auth.identities
DO $$
DECLARE
  v_account RECORD;
  v_auth_id UUID;
BEGIN
  FOR v_account IN
    SELECT *
    FROM (
      VALUES
        ('00000000-0000-4000-8000-000000000001'::uuid, 'hodcsetrial@gmail.com',        'hodcse@123',     'Dr. Lakshmi Narayana', 'hod'),
        ('00000000-0000-4000-8000-000000000011'::uuid, 'anitha.csetrial@gmail.com',    'anitha@123',     'Dr. Anitha Reddy',     'faculty'),
        ('00000000-0000-4000-8000-000000000012'::uuid, 'srinivas.csetrial@gmail.com',  'srinivas@123',   'Prof. Srinivas Rao',   'faculty'),
        ('00000000-0000-4000-8000-000000000013'::uuid, 'padmavathi.demo@svecw.edu.in', 'padmavathi@123', 'Ms. Padmavathi Devi',  'faculty'),
        ('00000000-0000-4000-8000-000000000014'::uuid, 'karthik.csetrial@gmail.com',   'karthik@123',    'Mr. Karthik Varma',    'faculty'),
        ('00000000-0000-4000-8000-000000000015'::uuid, 'ramesh.demo@svecw.edu.in',     'ramesh@123',     'Dr. Ramesh Babu',      'faculty'),
        ('00000000-0000-4000-8000-000000000021'::uuid, '24b01a05f2@svecw.edu.in',      '24b01a05f2',     'Student 24B01A05F2',   'student'),
        ('00000000-0000-4000-8000-000000000022'::uuid, '24b01a05f3@svecw.edu.in',      '24b01a05f3',     'Student 24B01A05F3',   'student')
    ) AS t(preferred_id, email, password, full_name, app_role)
  LOOP
    -- Check if an auth.users row already exists for this email
    SELECT id
    INTO v_auth_id
    FROM auth.users
    WHERE lower(email) = lower(v_account.email)
    LIMIT 1;

    IF v_auth_id IS NULL THEN
      -- Use preferred fixed UUID if available, otherwise generate a fresh UUID
      IF EXISTS (SELECT 1 FROM auth.users WHERE id = v_account.preferred_id) THEN
        v_auth_id := gen_random_uuid();
      ELSE
        v_auth_id := v_account.preferred_id;
      END IF;

      INSERT INTO auth.users (
        instance_id,
        id,
        aud,
        role,
        email,
        encrypted_password,
        email_confirmed_at,
        raw_app_meta_data,
        raw_user_meta_data,
        created_at,
        updated_at,
        confirmation_token,
        recovery_token,
        email_change_token_new,
        email_change
      )
      VALUES (
        '00000000-0000-0000-0000-000000000000',
        v_auth_id,
        'authenticated',
        'authenticated',
        lower(v_account.email),
        crypt(v_account.password, gen_random_salt('bf')),
        now(),
        jsonb_build_object('provider', 'email', 'providers', ARRAY['email']),
        jsonb_build_object('name', v_account.full_name, 'role', v_account.app_role),
        now(),
        now(),
        '',
        '',
        '',
        ''
      );
    ELSE
      UPDATE auth.users
      SET encrypted_password = crypt(v_account.password, gen_random_salt('bf')),
          email_confirmed_at = COALESCE(email_confirmed_at, now()),
          raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb)
            || jsonb_build_object('name', v_account.full_name, 'role', v_account.app_role),
          updated_at = now()
      WHERE id = v_auth_id;
    END IF;

    -- Ensure email identity exists for GoTrue signInWithPassword compatibility
    IF NOT EXISTS (
      SELECT 1
      FROM auth.identities
      WHERE user_id = v_auth_id
        AND provider = 'email'
    ) THEN
      INSERT INTO auth.identities (
        id,
        user_id,
        provider_id,
        identity_data,
        provider,
        last_sign_in_at,
        created_at,
        updated_at
      )
      VALUES (
        gen_random_uuid(),
        v_auth_id,
        v_auth_id::text,
        jsonb_build_object(
          'sub', v_auth_id::text,
          'email', lower(v_account.email),
          'email_verified', true
        ),
        'email',
        now(),
        now(),
        now()
      );
    END IF;
  END LOOP;
END $$;
