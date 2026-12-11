-- 008: charge can be a free-text range ("25-35", "45/40").
-- save_student_plan used (e->>'charge')::numeric, which raised on any text and
-- made the whole plan save fail. Take the first number instead; the full text
-- stays in weeks_data (jsonb), which is what the app reads back.
-- NB: substring(x from pattern) returns the FIRST CAPTURING group when the pattern has
-- parentheses, so the decimal part must use a non-capturing group (?:...).
create or replace function public.plan_charge_num(t text)
returns numeric language sql immutable as $$
  select nullif(substring(replace(coalesce(t,''), ',', '.') from '\d+(?:\.\d+)?'), '')::numeric
$$;

create or replace function public.save_student_plan(
  p_student uuid,
  p_week_count int,
  p_day_count int,
  p_exercises jsonb
)
returns void language plpgsql security invoker as $$
begin
  update public.workout_plans
    set week_count = p_week_count,
        day_count = p_day_count,
        updated_at = now()
    where student_id = p_student;

  delete from public.exercise_assignments
    where plan_id in (select id from public.workout_plans where student_id = p_student);

  insert into public.exercise_assignments
    (plan_id, day_number, position, name, tips, target_series, target_reps, target_charge, weeks_data, youtube_url)
    select
      (select id from public.workout_plans where student_id = p_student limit 1),
      (e->>'day')::int,
      (e->>'pos')::int,
      e->>'name',
      e->>'tips',
      (e->>'sets')::int,
      e->>'reps',
      public.plan_charge_num(e->>'charge'),
      (e->'weeks')::jsonb,
      e->>'video'
    from jsonb_array_elements(p_exercises) e;
end $$;
