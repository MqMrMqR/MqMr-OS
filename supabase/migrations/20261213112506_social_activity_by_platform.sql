-- Store only hourly counters, without URLs, usernames or visitor identifiers.
create table public.social_activity (
  hour_at timestamptz not null,
  platform text not null check (platform in ('github','instagram','youtube','x','discord')),
  action text not null check (action='open' or (action='copy' and platform='discord')),
  hits bigint not null default 1 check (hits>0),
  primary key(hour_at,platform,action)
);
alter table public.social_activity enable row level security;
revoke all on public.social_activity from public,anon,authenticated;
grant select,insert,update on public.social_activity to service_role;
create policy social_service on public.social_activity for all to service_role using (true) with check (true);

create function public.record_social_action(p_platform text,p_action text)
returns void language sql security invoker set search_path='' as $$
  insert into public.social_activity(hour_at,platform,action)
  values(date_trunc('hour',now()),p_platform,p_action)
  on conflict(hour_at,platform,action) do update set hits=public.social_activity.hits+1;
$$;

-- Use the same first bucket as the page-view chart, including Riyadh day boundaries.
create function public.site_traffic(p_range text)
returns jsonb language sql stable security invoker set search_path='' as $$
  with chart as (select public.home_traffic(p_range) as value),
  stats as (
    select platform,action,sum(hits) as total,
      coalesce(sum(hits) filter(where hour_at >= (chart.value #>> '{points,0,time}')::timestamptz),0) as period
    from public.social_activity cross join chart group by platform,action
  )
  select value || jsonb_build_object('social',coalesce((select jsonb_agg(stats) from stats),'[]'::jsonb))
  from chart
$$;
revoke all on function public.record_social_action(text,text),public.site_traffic(text) from public,anon,authenticated;
grant execute on function public.record_social_action(text,text),public.site_traffic(text) to service_role;
