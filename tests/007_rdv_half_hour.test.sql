-- Test of migration 007 — run in the Supabase SQL Editor AFTER the migration.
-- Everything happens inside a transaction that is rolled back: no data is kept.
-- Replace the two placeholders with your TEST accounts:
--   COACH_UUID         = profiles.id of the test coach
--   STUDENT_USER_UUID  = auth user id (student_profiles.user_id) of a test student of that coach
-- Each check prints "PASS ..." in the messages; any failure aborts with "FAIL ...".

begin;

select set_config('t.coach',   'COACH_UUID',        true),
       set_config('t.student', 'STUDENT_USER_UUID', true);

-- Fixture (as postgres): coach opens Sunday 09:00 → 11:30 (sessions up to 11:00–12:00)
delete from public.rdv_bookings       where coach_id = current_setting('t.coach')::uuid and day_label = 'Dim';
delete from public.coach_availability where coach_id = current_setting('t.coach')::uuid and day_label = 'Dim';
insert into public.coach_availability (coach_id, day_label, start_min)
select current_setting('t.coach')::uuid, 'Dim', m from unnest(array[540,570,600,630,660,690]) m;

do $$ begin
  if (select hour from public.coach_availability
       where coach_id = current_setting('t.coach')::uuid and day_label = 'Dim' and start_min = 570) <> 9 then
    raise exception 'FAIL trigger: hour not synced from start_min';
  end if;
  raise notice 'PASS trigger hour <- start_min';
end $$;

-- Act as the student
select set_config('request.jwt.claims',
  json_build_object('sub', current_setting('t.student'), 'role', 'authenticated')::text, true);
set local role authenticated;

do $$ begin
  perform public.book_rdv('Dim', 570);                       -- 09:30–10:30
  raise notice 'PASS booking 09:30 accepted';
end $$;

do $$ begin
  perform public.book_rdv('Dim', 540);                       -- 09:00 overlaps 09:30
  raise exception 'FAIL overlap 09:00 accepted';
exception when exclusion_violation then raise notice 'PASS 09:00 rejected (23P01)';
end $$;

do $$ begin
  perform public.book_rdv('Dim', 600);                       -- 10:00 overlaps 09:30
  raise exception 'FAIL overlap 10:00 accepted';
exception when exclusion_violation then raise notice 'PASS 10:00 rejected (23P01)';
end $$;

do $$ begin
  perform public.book_rdv('Dim', 630);                       -- 10:30 touches 09:30–10:30: OK
  raise notice 'PASS adjacent 10:30 accepted';
end $$;

do $$ begin
  perform public.book_rdv('Dim', 690);                       -- 11:30 needs 12:00, closed
  raise exception 'FAIL closed slot accepted';
exception when raise_exception then
  if sqlerrm <> 'slot_closed' then raise; end if;
  raise notice 'PASS 11:30 rejected (slot_closed)';
end $$;

do $$ begin
  perform public.book_rdv('Dim', 545);                       -- not a multiple of 30
  raise exception 'FAIL invalid start accepted';
exception when invalid_parameter_value then raise notice 'PASS 09:05 rejected (invalid_slot)';
end $$;

do $$ begin
  insert into public.rdv_bookings (coach_id, student_id, day_label, start_min)
  select current_setting('t.coach')::uuid, sp.id, 'Dim', 690
    from public.student_profiles sp where sp.user_id = auth.uid();
  raise exception 'FAIL direct insert by student allowed';
exception when insufficient_privilege then raise notice 'PASS direct insert blocked by RLS';
end $$;

do $$ begin
  if (select count(*) from public.rdv_taken_slots() where day_label = 'Dim') <> 2 then
    raise exception 'FAIL rdv_taken_slots does not return the 2 bookings';
  end if;
  raise notice 'PASS rdv_taken_slots sees 2 occupied starts';
end $$;

do $$ declare n int; begin
  delete from public.rdv_bookings where day_label = 'Dim' and start_min = 630;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL student could not cancel own booking'; end if;
  raise notice 'PASS student cancels own booking';
end $$;

do $$ declare n int; begin
  delete from public.coach_availability where coach_id = current_setting('t.coach')::uuid;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL student deleted coach availability'; end if;
  raise notice 'PASS student cannot touch availability';
end $$;

reset role;
rollback;
