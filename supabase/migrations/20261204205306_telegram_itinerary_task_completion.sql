create function public.mark_telegram_itinerary_task_done(requested_user uuid, task_key text)
returns void
language sql
security invoker
set search_path = ''
as $$
  insert into public.telegram_itinerary_settings as existing (user_id, settings)
    select requested_user, jsonb_build_object('completedTasks', jsonb_build_array(task_key))
    where task_key ~ '^(task|event|private):[A-Za-z0-9:_-]{1,250}$'
  on conflict (user_id) do update
    set settings = jsonb_set(existing.settings, '{completedTasks}',
      coalesce(existing.settings->'completedTasks', '[]'::jsonb) || (excluded.settings->'completedTasks'))
    where not (coalesce(existing.settings->'completedTasks', '[]'::jsonb) ? task_key);
$$;

revoke all on function public.mark_telegram_itinerary_task_done(uuid, text) from public, anon, authenticated;
grant execute on function public.mark_telegram_itinerary_task_done(uuid, text) to service_role;
