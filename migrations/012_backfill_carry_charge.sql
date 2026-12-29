-- 012: charge carry-over for history.
-- App rule (sync-core.js carryOverCharge): a week whose charge TARGET is empty uses the last
-- charge of an earlier week. This migration applies the same rule to already-completed logs
-- whose charge_kg is NULL, so Stats (progression, volume, records) see the carried charge.
--   * only logs with completed = true AND charge_kg IS NULL
--   * only when the plan target (exercise_assignments.weeks_data[week-1].charge) is EMPTY
--   * value = charge_kg of the latest earlier log of that exercise, else last non-empty plan
--     charge of an earlier week (plan_charge_num); else untouched (nothing invented)
--   * never overwrites a charge; touches charge_kg only; idempotent; plan is never modified
-- Run order (SQL editor, one block at a time). NOTHING below runs by itself.
--   STEP 1  backup table + function     STEP 2  DRY RUN (one student)
--   STEP 3  real run, check Stats       STEP 4  UNDO if needed      STEP 5  other students

-- ── STEP 1a ── backup ──
create table if not exists public.exercise_logs_carry_backup (
  id         bigserial primary key,
  run_id     uuid        not null,
  run_at     timestamptz not null default now(),
  student_id uuid        not null,
  log_id     uuid        not null,
  old_charge numeric                     -- always NULL by construction, kept for clarity
);
alter table public.exercise_logs_carry_backup enable row level security;  -- no policies: SQL editor only

-- ── STEP 1b ── function ──
create or replace function public.backfill_carry_charge(p_student uuid, p_dry_run boolean default true)
returns table (log_id uuid, day_number int, week_number int, exercise_name text, new_charge numeric, source text)
language plpgsql security invoker as $$
declare
  v_run uuid := gen_random_uuid();
  r record;
begin
  for r in
    with plan as (
      select a.name, a.day_number, a.weeks_data
      from public.exercise_assignments a
      join public.workout_plans wp on wp.id = a.plan_id
      where wp.student_id = p_student
    ),
    cand as (
      select distinct on (l.id) l.id, l.day_number, l.week_number, l.exercise_name, p.weeks_data
      from public.exercise_logs l
      join plan p on p.name = l.exercise_name and p.day_number = l.day_number
      where l.student_id = p_student
        and l.completed = true and l.charge_kg is null
        and l.week_number >= 2
        and nullif(btrim(coalesce(p.weeks_data -> (l.week_number - 1) ->> 'charge','')), '') is null
      order by l.id
    )
    select c.*,
      (select l2.charge_kg from public.exercise_logs l2
        where l2.student_id = p_student and l2.exercise_name = c.exercise_name
          and l2.day_number = c.day_number and l2.id <> c.id
          and l2.charge_kg is not null and l2.charge_kg > 0 and l2.week_number <= c.week_number
        order by l2.week_number desc, l2.logged_date desc limit 1) as from_log,
      (select public.plan_charge_num(x.w ->> 'charge')
         from jsonb_array_elements(c.weeks_data) with ordinality as x(w, n)
        where x.n < c.week_number
          and nullif(btrim(coalesce(x.w ->> 'charge','')), '') is not null
          and public.plan_charge_num(x.w ->> 'charge') is not null
        order by x.n desc limit 1) as from_plan
    from cand c
    order by c.day_number, c.week_number, c.exercise_name
  loop
    if coalesce(r.from_log, r.from_plan) is null then continue; end if;
    log_id := r.id; day_number := r.day_number; week_number := r.week_number;
    exercise_name := r.exercise_name;
    new_charge := coalesce(r.from_log, r.from_plan);
    source := case when r.from_log is not null then 'log' else 'plan' end;
    if not p_dry_run then
      insert into public.exercise_logs_carry_backup (run_id, student_id, log_id, old_charge) values (v_run, p_student, r.id, null);
      update public.exercise_logs l set charge_kg = new_charge where l.id = r.id and l.charge_kg is null;
    end if;
    return next;
  end loop;
end $$;

-- ── STEP 2 ── DRY RUN (replace the UUID with the student's student_profiles.id) ──
-- select * from public.backfill_carry_charge('<student-uuid>', true) order by 2,3,4;
-- ── STEP 3 ── REAL RUN ──
-- select * from public.backfill_carry_charge('<student-uuid>', false) order by 2,3,4;
-- ── STEP 4 ── UNDO (puts charge_kg back to NULL for the logs touched by the latest run) ──
-- update public.exercise_logs l set charge_kg = null
--   from public.exercise_logs_carry_backup b
--  where b.log_id = l.id and b.run_id = (select run_id from public.exercise_logs_carry_backup order by id desc limit 1);
-- ── STEP 5 ── all students ──
-- select sp.id, count(*) from public.student_profiles sp,
--   lateral public.backfill_carry_charge(sp.id, true) f group by 1;
