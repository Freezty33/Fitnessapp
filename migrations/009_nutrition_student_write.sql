-- 009: the student can edit their own nutrition plan (coach already can).
-- plan_data stays one jsonb document per student; `version` gives optimistic
-- concurrency: a client updates `where version = <last seen>` and, if nobody
-- matched, re-fetches, merges (see nutrition-core.js) and retries.

alter table public.nutrition_plans add column if not exists version int not null default 1;

-- Student can insert / update their own row, and only with their own coach as coach_id.
drop policy if exists "student inserts own nutrition plan" on public.nutrition_plans;
create policy "student inserts own nutrition plan"
  on public.nutrition_plans for insert
  with check (exists (
    select 1 from public.student_profiles sp
    where sp.id = student_id and sp.user_id = auth.uid() and sp.coach_id = nutrition_plans.coach_id
  ));

drop policy if exists "student updates own nutrition plan" on public.nutrition_plans;
create policy "student updates own nutrition plan"
  on public.nutrition_plans for update
  using (exists (
    select 1 from public.student_profiles sp
    where sp.id = student_id and sp.user_id = auth.uid()))
  with check (exists (
    select 1 from public.student_profiles sp
    where sp.id = student_id and sp.user_id = auth.uid() and sp.coach_id = nutrition_plans.coach_id));

-- Coach edits already covered by "coach manages nutrition plans" (for all, with check i_coach).
-- Realtime already enabled in 004.
