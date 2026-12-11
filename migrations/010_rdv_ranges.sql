-- 010 — RDV: availability as RANGES, 15-minute step, 06:00–21:00.
--
-- Why: one row per open half-hour (007) would become 60 rows per day at 15 min.
-- Now the coach's availability is a handful of ranges per weekday
-- (coach_hours: [start_min, end_min)), and a session may start every 15 min
-- anywhere a range contains the whole session.
--
-- Backward compatible on purpose: coach_availability, book_rdv() and
-- rdv_taken_slots() from 007 are left untouched, so an already-deployed front
-- keeps working while the new one is tested. The new front uses coach_hours,
-- book_rdv_slot(), rdv_taken_ranges(), set_availability(), set_day_availability().
--
-- NOT TESTED against a live database in the dev session: run it on a Supabase
-- test branch/project first (see tests/010_rdv_ranges.test.sql), then in prod.
-- Re-runnable.

create extension if not exists btree_gist with schema extensions;

-- ── 1. coach_hours ──────────────────────────────────────────────────────────
create table if not exists public.coach_hours (
  id         uuid primary key default gen_random_uuid(),
  coach_id   uuid not null references public.profiles(id) on delete cascade,
  day_label  text not null check (day_label in ('Lun','Mar','Mer','Jeu','Ven','Sam','Dim')),
  start_min  smallint not null,
  end_min    smallint not null,
  constraint coach_hours_ok check (
    start_min % 15 = 0 and end_min % 15 = 0
    and start_min >= 360 and end_min <= 1260 and end_min > start_min),
  constraint coach_hours_no_overlap exclude using gist (
    coach_id with =, day_label with =, int4range(start_min::int, end_min::int) with &&)
);
create index if not exists coach_hours_coach_day on public.coach_hours (coach_id, day_label);

alter table public.coach_hours enable row level security;
drop policy if exists "coach manages own hours" on public.coach_hours;
create policy "coach manages own hours" on public.coach_hours for all
  using (coach_id = auth.uid()) with check (coach_id = auth.uid());
drop policy if exists "student reads own coach hours" on public.coach_hours;
create policy "student reads own coach hours" on public.coach_hours for select
  using (exists (select 1 from public.student_profiles sp
                  where sp.user_id = auth.uid() and sp.coach_id = coach_hours.coach_id));

alter table public.coach_hours replica identity full;
do $$ begin
  alter publication supabase_realtime add table public.coach_hours;
exception when duplicate_object then null;
end $$;

-- ── 2. Existing half-hour rows -> ranges (gaps-and-islands) ─────────────────
insert into public.coach_hours (coach_id, day_label, start_min, end_min)
select coach_id, day_label, min(start_min), max(start_min) + 30
  from (
    select coach_id, day_label, start_min,
           start_min - 30 * row_number() over (partition by coach_id, day_label order by start_min) as grp
      from public.coach_availability
     where start_min >= 360 and start_min + 30 <= 1260
  ) t
 group by coach_id, day_label, grp
on conflict do nothing;

-- ── 3. Bookings carry their duration; step relaxed to 15 min ────────────────
alter table public.rdv_bookings add column if not exists dur_min smallint not null default 60;

alter table public.rdv_bookings drop constraint if exists rdv_no_overlap;
alter table public.rdv_bookings drop column if exists slot;
alter table public.rdv_bookings add column slot int4range
  generated always as (int4range(start_min::int, start_min::int + dur_min::int)) stored;
alter table public.rdv_bookings add constraint rdv_no_overlap
  exclude using gist (coach_id with =, day_label with =, slot with &&);

alter table public.rdv_bookings drop constraint if exists rdv_start_ok;
alter table public.rdv_bookings add constraint rdv_start_ok
  check (start_min % 15 = 0 and start_min between 0 and 1380 and dur_min between 15 and 240);

-- ── 4. RPCs ─────────────────────────────────────────────────────────────────
-- Student books [p_start_min, p_start_min + p_dur): some coach range must contain it.
create or replace function public.book_rdv_slot(p_day text, p_start_min int, p_dur int default 60)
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
     or p_start_min % 15 <> 0 or p_start_min not between 360 and 1260
     or p_dur % 15 <> 0 or p_dur not between 15 and 240 then
    raise exception 'invalid_slot' using errcode = '22023';
  end if;
  if not exists (select 1 from public.coach_hours h
                  where h.coach_id = v_coach and h.day_label = p_day
                    and h.start_min <= p_start_min and h.end_min >= p_start_min + p_dur) then
    raise exception 'slot_closed';
  end if;
  insert into public.rdv_bookings (coach_id, student_id, day_label, hour, start_min, dur_min)
  values (v_coach, v_sid, p_day, p_start_min / 60, p_start_min, p_dur)
  returning * into v_row;     -- overlap -> 23P01 from rdv_no_overlap
  return v_row;
end $$;

-- Occupied sessions of the caller's coach (student) or of the caller (coach),
-- without exposing who booked them.
create or replace function public.rdv_taken_ranges()
returns table (day_label text, start_min int, dur_min int)
language sql stable security definer set search_path = public as $$
  select b.day_label, b.start_min::int, b.dur_min::int
    from public.rdv_bookings b
   where b.coach_id = auth.uid()
      or b.coach_id = (select sp.coach_id from public.student_profiles sp
                        where sp.user_id = auth.uid() limit 1);
$$;

-- Coach opens (p_open = true) or closes (false) [p_from, p_to) on one weekday.
-- Opening merges with overlapping/adjacent ranges; closing splits them.
-- Existing bookings are NOT touched (the coach cancels those explicitly).
create or replace function public.set_availability(p_day text, p_from int, p_to int, p_open boolean)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_coach uuid := auth.uid();
  v_lo int;
  v_hi int;
  r record;
begin
  if not exists (select 1 from public.profiles where id = v_coach and role = 'coach') then
    raise exception 'not_a_coach' using errcode = '42501';
  end if;
  if p_day not in ('Lun','Mar','Mer','Jeu','Ven','Sam','Dim')
     or p_from % 15 <> 0 or p_to % 15 <> 0
     or p_from < 360 or p_to > 1260 or p_to <= p_from then
    raise exception 'invalid_range' using errcode = '22023';
  end if;

  if p_open then
    select min(h.start_min), max(h.end_min) into v_lo, v_hi
      from public.coach_hours h
     where h.coach_id = v_coach and h.day_label = p_day
       and h.start_min <= p_to and h.end_min >= p_from;
    v_lo := least(coalesce(v_lo, p_from), p_from);
    v_hi := greatest(coalesce(v_hi, p_to), p_to);
    delete from public.coach_hours h
     where h.coach_id = v_coach and h.day_label = p_day
       and h.start_min <= p_to and h.end_min >= p_from;
    insert into public.coach_hours (coach_id, day_label, start_min, end_min)
    values (v_coach, p_day, v_lo, v_hi);
  else
    for r in
      select h.id, h.start_min, h.end_min from public.coach_hours h
       where h.coach_id = v_coach and h.day_label = p_day
         and h.start_min < p_to and h.end_min > p_from
    loop
      delete from public.coach_hours where id = r.id;
      if r.start_min < p_from then
        insert into public.coach_hours (coach_id, day_label, start_min, end_min)
        values (v_coach, p_day, r.start_min, p_from);
      end if;
      if r.end_min > p_to then
        insert into public.coach_hours (coach_id, day_label, start_min, end_min)
        values (v_coach, p_day, p_to, r.end_min);
      end if;
    end loop;
  end if;
end $$;

-- Replace the whole day by a list of ranges: [{"start":540,"end":720}, ...]
-- (templates, "copy this day to...", "open the week").
create or replace function public.set_day_availability(p_day text, p_ranges jsonb)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_coach uuid := auth.uid();
  e jsonb;
begin
  if not exists (select 1 from public.profiles where id = v_coach and role = 'coach') then
    raise exception 'not_a_coach' using errcode = '42501';
  end if;
  if p_day not in ('Lun','Mar','Mer','Jeu','Ven','Sam','Dim') then
    raise exception 'invalid_range' using errcode = '22023';
  end if;
  delete from public.coach_hours where coach_id = v_coach and day_label = p_day;
  for e in select x from jsonb_array_elements(coalesce(p_ranges, '[]'::jsonb)) x
            order by (x->>'start')::int
  loop
    perform public.set_availability(p_day, (e->>'start')::int, (e->>'end')::int, true);
  end loop;
end $$;

revoke all on function public.book_rdv_slot(text, int, int)        from public;
revoke all on function public.rdv_taken_ranges()                   from public;
revoke all on function public.set_availability(text, int, int, boolean) from public;
revoke all on function public.set_day_availability(text, jsonb)    from public;
grant execute on function public.book_rdv_slot(text, int, int)        to authenticated;
grant execute on function public.rdv_taken_ranges()                   to authenticated;
grant execute on function public.set_availability(text, int, int, boolean) to authenticated;
grant execute on function public.set_day_availability(text, jsonb)    to authenticated;
