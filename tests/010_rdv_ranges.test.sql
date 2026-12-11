-- Test of migration 010 — run in the Supabase SQL Editor of a TEST project/branch
-- AFTER the migration. Everything is rolled back at the end.
-- Replace:  COACH_UUID = profiles.id of a test coach
--           STUDENT_USER_UUID = auth user id (student_profiles.user_id) of a test student of that coach
-- Each check prints "PASS ..."; any failure aborts with "FAIL ...".

begin;

select set_config('t.coach',   'COACH_UUID',        true),
       set_config('t.student', 'STUDENT_USER_UUID', true);

delete from public.rdv_bookings where coach_id = current_setting('t.coach')::uuid and day_label = 'Dim';
delete from public.coach_hours  where coach_id = current_setting('t.coach')::uuid and day_label = 'Dim';

-- Act as the coach
select set_config('request.jwt.claims',
  json_build_object('sub', current_setting('t.coach'), 'role', 'authenticated')::text, true);
set local role authenticated;

do $$ declare n int; begin
  perform public.set_availability('Dim', 540, 720, true);    -- 09:00-12:00
  perform public.set_availability('Dim', 720, 780, true);    -- 12:00-13:00 adjacent -> merged
  select count(*) into n from public.coach_hours
   where coach_id = current_setting('t.coach')::uuid and day_label = 'Dim' and start_min = 540 and end_min = 780;
  if n <> 1 then raise exception 'FAIL adjacent ranges not merged'; end if;
  raise notice 'PASS open + merge adjacent';
end $$;

do $$ declare n int; begin
  perform public.set_availability('Dim', 600, 660, false);   -- close 10:00-11:00 -> split
  select count(*) into n from public.coach_hours
   where coach_id = current_setting('t.coach')::uuid and day_label = 'Dim'
     and ((start_min = 540 and end_min = 600) or (start_min = 660 and end_min = 780));
  if n <> 2 then raise exception 'FAIL close did not split'; end if;
  raise notice 'PASS close splits a range';
end $$;

do $$ begin
  perform public.set_availability('Dim', 545, 600, true);    -- not a multiple of 15
  raise exception 'FAIL invalid range accepted';
exception when invalid_parameter_value then raise notice 'PASS invalid range rejected';
end $$;

do $$ begin
  perform public.set_availability('Dim', 300, 400, true);    -- before 06:00
  raise exception 'FAIL out-of-hours range accepted';
exception when invalid_parameter_value then raise notice 'PASS out-of-hours rejected';
end $$;

-- Back to a clean day: 09:00-12:00
do $$ begin
  perform public.set_day_availability('Dim', '[{"start":540,"end":720}]'::jsonb);
  raise notice 'PASS set_day_availability';
end $$;

-- Act as the student
reset role;
select set_config('request.jwt.claims',
  json_build_object('sub', current_setting('t.student'), 'role', 'authenticated')::text, true);
set local role authenticated;

do $$ begin
  perform public.book_rdv_slot('Dim', 555);                  -- 09:15-10:15
  raise notice 'PASS 09:15 booking accepted';
end $$;

do $$ begin
  perform public.book_rdv_slot('Dim', 570);                  -- 09:30 overlaps
  raise exception 'FAIL overlap accepted';
exception when exclusion_violation then raise notice 'PASS overlap rejected (23P01)';
end $$;

do $$ begin
  perform public.book_rdv_slot('Dim', 615);                  -- 10:15-11:15 touches: OK
  raise notice 'PASS adjacent 10:15 accepted';
end $$;

do $$ begin
  perform public.book_rdv_slot('Dim', 690);                  -- 11:30-12:30 exceeds the 12:00 end
  raise exception 'FAIL session beyond range accepted';
exception when raise_exception then
  if sqlerrm <> 'slot_closed' then raise; end if;
  raise notice 'PASS 11:30 rejected (slot_closed)';
end $$;

do $$ begin
  perform public.set_availability('Dim', 540, 600, false);   -- a student cannot edit hours
  raise exception 'FAIL student edited availability';
exception when insufficient_privilege then raise notice 'PASS student cannot set_availability';
end $$;

rollback;
