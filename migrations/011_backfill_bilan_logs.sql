-- 011: backfill missing exercise data for (day, week) slots that already have a bilan.
-- Same rule as the app's auto-completion at bilan time (stats-core.js autoFillWeek):
--   * only fills what is EMPTY, never overwrites a value typed by the student
--   * done_value = "SxR" (lower bound of a reps range, "max" kept), series/reps = targets
--   * charge_kg  = student's own charge, else last charge logged on an earlier week, else the plan target
--   * rows are flagged notes = 'backfill' (inserted rows) so they can be told apart / undone
-- Run order (SQL editor, one block at a time). NOTHING below runs by itself.
--   STEP 1  create the backup table + function (this file's first two blocks)
--   STEP 2  DRY RUN for one student  -> read the result, nothing is written
--   STEP 3  real run for that student, then check the Stats tab
--   STEP 4  (optional) undo with the UNDO block
--   STEP 5  other students, one at a time

-- ── STEP 1a ── backup table (old values of every row the backfill touches) ──
create table if not exists public.exercise_logs_backfill_backup (
  id         bigserial primary key,
  run_id     uuid        not null,
  run_at     timestamptz not null default now(),
  student_id uuid        not null,
  action     text        not null check (action in ('insert','update')),
  log_id     uuid        not null,
  old_row    jsonb                       -- null for inserts
);
alter table public.exercise_logs_backfill_backup enable row level security;  -- no policies: service role / SQL editor only

-- ── STEP 1b ── function ───────────────────────────────────────────────────
create or replace function public.backfill_bilan_logs(p_student uuid, p_dry_run boolean default true)
returns table (
  action        text,
  day_number    int,
  week_number   int,
  exercise_name text,
  done_value    text,
  charge_kg     numeric,
  existing_log  uuid
)
language plpgsql security invoker as $$
declare
  v_run uuid := gen_random_uuid();
  r record;
  v_id uuid;
begin
  for r in
    with fb as (
      select f.day_number, f.week_number, f.created_at::date as fdate
      from public.session_feedback f
      where f.student_id = p_student
    ),
    plan as (
      select a.name, a.day_number, a.position, wp.week_count, a.weeks_data
      from public.exercise_assignments a
      join public.workout_plans wp on wp.id = a.plan_id
      where wp.student_id = p_student
    ),
    slot as (
      select fb.day_number, fb.week_number, fb.fdate, p.name, p.position,
             p.weeks_data -> (fb.week_number - 1) as w,
             p.weeks_data
      from fb
      join plan p on p.day_number = fb.day_number and fb.week_number <= p.week_count
    ),
    planned as (
      -- mirrors _exPlanned: the week has a target, or no other week has one
      select s.*,
        nullif(btrim(coalesce(s.w->>'series','')), '') as t_series,
        nullif(btrim(coalesce(s.w->>'reps','')),   '') as t_reps,
        nullif(btrim(coalesce(s.w->>'charge','')), '') as t_charge
      from slot s
      where s.w is not null
        -- a « réalisé » already stored in the plan (even '0') is the student's/coach's value: never touch it
        and nullif(btrim(coalesce(s.w->>'done','')), '') is null
    ),
    calc as (
      select pl.*,
        lg.id as log_id, lg.completed as l_completed, lg.done_value as l_done,
        lg.series_done as l_series, lg.reps_done as l_reps, lg.charge_kg as l_charge, lg.notes as l_notes,
        (select l2.charge_kg from public.exercise_logs l2
          where l2.student_id = p_student and l2.exercise_name = pl.name
            and l2.charge_kg is not null and l2.charge_kg > 0
            and (l2.week_number < pl.week_number)
          order by l2.week_number desc, l2.logged_date desc limit 1) as prev_charge
      from planned pl
      left join lateral (
        select l.* from public.exercise_logs l
        where l.student_id = p_student and l.exercise_name = pl.name
          and l.day_number = pl.day_number and l.week_number = pl.week_number
        order by l.logged_date desc limit 1
      ) lg on true
      where pl.t_series is not null or pl.t_reps is not null or pl.t_charge is not null
         or not exists (
              select 1 from jsonb_array_elements(pl.weeks_data) x
              where coalesce(nullif(btrim(x->>'series'),''), nullif(btrim(x->>'reps'),''), nullif(btrim(x->>'charge'),'')) is not null)
    )
    select c.*,
      case
        when c.t_series is not null and c.t_reps is not null then
          c.t_series || 'x' || case when lower(c.t_reps) = 'max' then ' max'
                                    else coalesce(substring(c.t_reps from '\d+'), c.t_reps) end
        else '✓'
      end as new_done,
      coalesce(c.l_charge, c.prev_charge, public.plan_charge_num(c.t_charge)) as new_charge
    from calc c
  loop
    if r.log_id is null then
      action := 'insert';
      done_value := r.new_done; charge_kg := r.new_charge; existing_log := null;
      day_number := r.day_number; week_number := r.week_number; exercise_name := r.name;
      if not p_dry_run then
        insert into public.exercise_logs
          (student_id, exercise_name, day_number, logged_date, week_number,
           series_done, reps_done, charge_kg, completed, done_value, notes)
        values (p_student, r.name, r.day_number, r.fdate, r.week_number,
                r.t_series, r.t_reps, r.new_charge, true, r.new_done, 'backfill')
        returning id into v_id;
        insert into public.exercise_logs_backfill_backup (run_id, student_id, action, log_id, old_row)
        values (v_run, p_student, 'insert', v_id, null);
      end if;
      return next;
    elsif not (coalesce(r.l_completed, false)
               and nullif(btrim(coalesce(r.l_done,'')), '') is not null) then
      action := 'update';
      done_value := coalesce(nullif(btrim(coalesce(r.l_done,'')), ''), r.new_done);
      charge_kg := r.new_charge; existing_log := r.log_id;
      day_number := r.day_number; week_number := r.week_number; exercise_name := r.name;
      if not p_dry_run then
        insert into public.exercise_logs_backfill_backup (run_id, student_id, action, log_id, old_row)
        select v_run, p_student, 'update', l.id, to_jsonb(l) from public.exercise_logs l where l.id = r.log_id;
        update public.exercise_logs l set
          done_value  = coalesce(nullif(btrim(coalesce(l.done_value,'')), ''), r.new_done),
          series_done = coalesce(nullif(btrim(coalesce(l.series_done,'')), ''), r.t_series),
          reps_done   = coalesce(nullif(btrim(coalesce(l.reps_done,'')), ''), r.t_reps),
          charge_kg   = coalesce(l.charge_kg, r.new_charge),
          completed   = true,
          notes       = case when coalesce(l.notes,'') = '' then 'backfill' else l.notes end
        where l.id = r.log_id;
      end if;
      return next;
    end if;
  end loop;
end $$;

-- ── STEP 2 ── DRY RUN (writes nothing). Replace the uuid by the student's id. ──
--   select * from public.backfill_bilan_logs('<student_id>'::uuid, true) order by 2,3,4;
--   -- student id of Thibault:
--   -- select sp.id from student_profiles sp join profiles p on p.id = sp.user_id where p.full_name ilike '%hemery%';

-- ── STEP 3 ── REAL RUN (idempotent: a second run returns 0 rows) ──
--   select * from public.backfill_bilan_logs('<student_id>'::uuid, false);

-- ── STEP 4 ── UNDO the last backfill of a student ──
--   -- 4a. restore the rows that were updated
--   update public.exercise_logs l set
--     done_value = b.old_row->>'done_value', series_done = b.old_row->>'series_done',
--     reps_done  = b.old_row->>'reps_done',  charge_kg = (b.old_row->>'charge_kg')::numeric,
--     completed  = (b.old_row->>'completed')::boolean, notes = b.old_row->>'notes'
--   from public.exercise_logs_backfill_backup b
--   where b.log_id = l.id and b.action = 'update' and b.student_id = '<student_id>'::uuid
--     and b.run_id = (select run_id from public.exercise_logs_backfill_backup
--                     where student_id = '<student_id>'::uuid order by run_at desc limit 1);
--   -- 4b. delete the rows that were inserted (goes through the archive trigger from 005)
--   delete from public.exercise_logs l using public.exercise_logs_backfill_backup b
--   where b.log_id = l.id and b.action = 'insert' and b.student_id = '<student_id>'::uuid
--     and b.run_id = (select run_id from public.exercise_logs_backfill_backup
--                     where student_id = '<student_id>'::uuid order by run_at desc limit 1);
