-- 007 — RDV: 30-minute start times, fixed 60-minute duration, server-side
-- overlap protection and RLS cleanup.
--
-- Model stays weekly/recurring (day_label 'Lun'..'Dim', no date).
--  * coach_availability: one row per OPEN HALF-HOUR (start_min = minutes since
--    midnight, multiple of 30). Existing hourly rows are split into :00 + :30.
--  * rdv_bookings: start_min + generated slot [start_min, start_min+60) and an
--    EXCLUDE constraint, so two overlapping bookings for the same coach/day can
--    never coexist, even when inserted at the same instant (error 23P01).
--  * Students book only through book_rdv() (derives student/coach from
--    auth.uid(), checks both half-hours are open). They see occupied slots via
--    rdv_taken_slots() without seeing who booked them.
--  * `hour` is kept and kept in sync by a trigger during the transition, so a
--    cached old client keeps reading/inserting.
--
-- Run once in the Supabase SQL Editor, right before deploying the matching front.
-- Re-runnable.

create extension if not exists btree_gist with schema extensions;

-- ── 1. Drop the old (coach_id, day_label, hour) unique constraints/indexes ──
-- (two half-hours share the same hour; names differ per environment)
do $$
declare r record;
begin
  for r in
    select c.conrelid::regclass as tbl, c.conname
      from pg_constraint c
     where c.contype = 'u'
       and c.conrelid in ('public.coach_availability'::regclass, 'public.rdv_bookings'::regclass)
       and exists (select 1 from pg_attribute a
                    where a.attrelid = c.conrelid and a.attnum = any (c.conkey) and a.attname = 'hour')
  loop
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
  end loop;

  for r in
    select schemaname, indexname
      from pg_indexes
     where schemaname = 'public'
       and tablename in ('coach_availability', 'rdv_bookings')
       and indexdef ilike 'create unique index%'
       and indexdef ilike '%hour%'
  loop
    execute format('drop index %I.%I', r.schemaname, r.indexname);
  end loop;
end $$;

-- ── 2. start_min columns + hour <-> start_min sync ──────────────────────────
alter table public.coach_availability add column if not exists start_min smallint;
alter table public.rdv_bookings       add column if not exists start_min smallint;

update public.coach_availability set start_min = hour * 60 where start_min is null;
update public.rdv_bookings       set start_min = hour * 60 where start_min is null;

create or replace function public.rdv_sync_hour() returns trigger
language plpgsql as $$
begin
  if new.start_min is null then new.start_min := new.hour * 60; end if;  -- old client
  new.hour := new.start_min / 60;
  return new;
end $$;

drop trigger if exists trg_rdv_sync_hour on public.coach_availability;
create trigger trg_rdv_sync_hour before insert or update on public.coach_availability
  for each row execute function public.rdv_sync_hour();
drop trigger if exists trg_rdv_sync_hour on public.rdv_bookings;
create trigger trg_rdv_sync_hour before insert or update on public.rdv_bookings
  for each row execute function public.rdv_sync_hour();

-- Split every open hour into its :00 and :30 half-hours
insert into public.coach_availability (coach_id, day_label, hour, start_min)
select a.coach_id, a.day_label, a.hour, a.hour * 60 + 30
  from public.coach_availability a
 where a.start_min = a.hour * 60
   and not exists (select 1 from public.coach_availability b
                    where b.coach_id = a.coach_id and b.day_label = a.day_label
                      and b.start_min = a.hour * 60 + 30);

-- Remove possible duplicates left by the old check-then-insert toggle
delete from public.coach_availability a
 using public.coach_availability b
 where a.coach_id = b.coach_id and a.day_label = b.day_label
   and a.start_min = b.start_min and a.ctid > b.ctid;

alter table public.coach_availability alter column start_min set not null;
alter table public.rdv_bookings       alter column start_min set not null;

-- ── 3. Constraints ──────────────────────────────────────────────────────────
alter table public.coach_availability drop constraint if exists coach_avail_start_ok;
alter table public.coach_availability add constraint coach_avail_start_ok
  check (start_min % 30 = 0 and start_min between 0 and 1410);
create unique index if not exists coach_avail_cell_uniq
  on public.coach_availability (coach_id, day_label, start_min);

alter table public.rdv_bookings drop constraint if exists rdv_start_ok;
alter table public.rdv_bookings add constraint rdv_start_ok
  check (start_min % 30 = 0 and start_min between 0 and 1380);

alter table public.rdv_bookings add column if not exists slot int4range
  generated always as (int4range(start_min, start_min + 60)) stored;

alter table public.rdv_bookings drop constraint if exists rdv_no_overlap;
alter table public.rdv_bookings add constraint rdv_no_overlap
  exclude using gist (coach_id with =, day_label with =, slot with &&);

-- ── 4. RPCs ─────────────────────────────────────────────────────────────────
create or replace function public.book_rdv(p_day text, p_start_min int)
returns public.rdv_bookings
language plpgsql security definer set search_path = public as $$
declare
  v_sid   uuid;
  v_coach uuid;
  v_row   public.rdv_bookings;
begin
  select sp.id, sp.coach_id into v_sid, v_coach
    from public.student_profiles sp where sp.user_id = auth.uid() limit 1;
  if v_sid is null or v_coach is null then
    raise exception 'not_a_student' using errcode = '42501';
  end if;
  if p_day not in ('Lun','Mar','Mer','Jeu','Ven','Sam','Dim')
     or p_start_min % 30 <> 0 or p_start_min not between 0 and 1380 then
    raise exception 'invalid_slot' using errcode = '22023';
  end if;
  if (select count(*) from public.coach_availability
       where coach_id = v_coach and day_label = p_day
         and start_min in (p_start_min, p_start_min + 30)) < 2 then
    raise exception 'slot_closed';
  end if;
  insert into public.rdv_bookings (coach_id, student_id, day_label, hour, start_min)
  values (v_coach, v_sid, p_day, p_start_min / 60, p_start_min)
  returning * into v_row;     -- overlap -> 23P01 from rdv_no_overlap
  return v_row;
end $$;

-- Occupied start times of the caller's coach (student) or of the caller (coach),
-- without exposing who booked them.
create or replace function public.rdv_taken_slots()
returns table (day_label text, start_min int)
language sql stable security definer set search_path = public as $$
  select b.day_label, b.start_min::int
    from public.rdv_bookings b
   where b.coach_id = auth.uid()
      or b.coach_id = (select sp.coach_id from public.student_profiles sp
                        where sp.user_id = auth.uid() limit 1);
$$;

revoke all on function public.book_rdv(text, int)  from public;
revoke all on function public.rdv_taken_slots()    from public;
grant execute on function public.book_rdv(text, int) to authenticated;
grant execute on function public.rdv_taken_slots()   to authenticated;

-- ── 5. RLS cleanup (duplicates removed, explicit WITH CHECK) ────────────────
drop policy if exists "coach manages availability"       on public.coach_availability;
drop policy if exists "coach_availability_read"          on public.coach_availability;
drop policy if exists "coach_availability_write"         on public.coach_availability;
drop policy if exists "student reads coach availability" on public.coach_availability;
drop policy if exists "coach manages own availability"   on public.coach_availability;
drop policy if exists "student reads own coach availability" on public.coach_availability;

create policy "coach manages own availability" on public.coach_availability for all
  using (coach_id = auth.uid()) with check (coach_id = auth.uid());
create policy "student reads own coach availability" on public.coach_availability for select
  using (exists (select 1 from public.student_profiles sp
                  where sp.user_id = auth.uid() and sp.coach_id = coach_availability.coach_id));

drop policy if exists "coach deletes bookings"       on public.rdv_bookings;
drop policy if exists "coach reads all bookings"     on public.rdv_bookings;
drop policy if exists "rdv_bookings_access"          on public.rdv_bookings;
drop policy if exists "student manages own bookings" on public.rdv_bookings;
drop policy if exists "coach manages own bookings"   on public.rdv_bookings;
drop policy if exists "student reads own bookings"   on public.rdv_bookings;
drop policy if exists "student cancels own booking"  on public.rdv_bookings;

create policy "coach manages own bookings" on public.rdv_bookings for all
  using (coach_id = auth.uid()) with check (coach_id = auth.uid());
create policy "student reads own bookings" on public.rdv_bookings for select
  using (exists (select 1 from public.student_profiles sp
                  where sp.id = rdv_bookings.student_id and sp.user_id = auth.uid()));
create policy "student cancels own booking" on public.rdv_bookings for delete
  using (exists (select 1 from public.student_profiles sp
                  where sp.id = rdv_bookings.student_id and sp.user_id = auth.uid()));
-- No student INSERT/UPDATE policy: booking goes through book_rdv() only.

-- Realtime DELETE payloads need the full old row for filtered subscriptions
alter table public.rdv_bookings       replica identity full;
alter table public.coach_availability replica identity full;
