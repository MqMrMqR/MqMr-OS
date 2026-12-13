alter table public.connect_accounts
  add column valid_until timestamptz,
  add column last_login timestamptz,
  add column max_downloads integer check (max_downloads > 0),
  add column downloads integer not null default 0;

create or replace function public.connect_login(p_email text, p_password text, p_hash text)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  account public.connect_accounts%rowtype;
begin
  if octet_length(p_password) > 72 or p_password is null or p_hash !~ '^[a-f0-9]{64}$' then
    return false;
  end if;
  -- Serialize attempts and credential changes for just this account.
  select * into account from public.connect_accounts where email = p_email for update;
  if not found or not account.enabled or account.valid_until <= now() or account.retry_at > now() then return false; end if;
  if extensions.crypt(p_password, account.password_hash) <> account.password_hash then
    update public.connect_accounts set
      failed = case when failed >= 4 then 0 else failed + 1 end,
      retry_at = case when failed >= 4 then now() + interval '15 minutes' end
      where id = account.id;
    return false;
  end if;
  update public.connect_accounts set last_login = now(), session_hash = p_hash, expires_at = now() + interval '1 hour',
    failed = 0, retry_at = null where id = account.id;
  return true;
end $$;

create table public.connect_files (
  account_id uuid references public.connect_accounts on delete cascade,
  object_key text not null,
  valid_until timestamptz,
  max_downloads integer check (max_downloads > 0),
  downloads integer not null default 0,
  share_only boolean not null default false,
  link_hash text unique,
  link_until timestamptz,
  removed boolean not null default false,
  primary key(account_id, object_key)
);
create table public.connect_history (
  account_id uuid not null references public.connect_accounts on delete cascade,
  started_at timestamptz not null default now(),
  object_key text not null,
  via_link boolean not null
);
create index connect_history_by_guest on public.connect_history(account_id, started_at desc);
create table public.home_views (
  hour_at timestamptz primary key,
  views bigint not null default 1
);
alter table public.connect_files enable row level security;
alter table public.connect_history enable row level security;
alter table public.home_views enable row level security;
create policy files_service on public.connect_files for all to service_role using (true) with check (true);
create policy history_service on public.connect_history for all to service_role using (true) with check (true);
create policy views_service on public.home_views for all to service_role using (true) with check (true);
revoke all on public.connect_files, public.connect_history, public.home_views from public,anon,authenticated;
grant select,insert,update,delete on public.connect_files, public.connect_history, public.home_views to service_role;

-- Authorize and debit a transfer in one transaction, including concurrent requests.
create function public.connect_claim(p_id uuid, p_key text, p_session text, p_link text)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  a public.connect_accounts%rowtype;
  f public.connect_files%rowtype;
begin
  select * into a from public.connect_accounts where id=p_id for update;
  if not found or not a.enabled or a.valid_until <= now() or a.downloads >= a.max_downloads
    or p_session is null or a.session_hash is distinct from p_session
    or a.expires_at is null or a.expires_at <= now() then return false; end if;

  insert into public.connect_files(account_id,object_key) values(p_id,p_key) on conflict do nothing;
  select * into f from public.connect_files where account_id=p_id and object_key=p_key for update;
  if f.removed or f.valid_until <= now() or f.downloads >= f.max_downloads then return false; end if;
  if p_link is null then
    if f.share_only then return false; end if;
  elsif f.link_hash is distinct from p_link or f.link_until is null or f.link_until <= now() then
    return false;
  end if;
  update public.connect_files set downloads=downloads+1,
    link_hash=case when p_link is null then link_hash end,
    link_until=case when p_link is null then link_until end
    where account_id=p_id and object_key=p_key;
  update public.connect_accounts set downloads=downloads+1 where id=p_id;
  insert into public.connect_history(account_id,object_key,via_link) values(p_id,p_key,p_link is not null);
  return true;
end $$;

create function public.record_home_view()
returns void language sql security invoker set search_path = '' as $$
  insert into public.home_views(hour_at) values(date_trunc('hour',now()))
  on conflict(hour_at) do update set views=public.home_views.views+1;
$$;
create function public.home_traffic(p_range text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with config as (
    select case when p_range='24h' then 'hour' else 'day' end unit,
      case when p_range='24h' then 24 when p_range='7d' then 7 else 30 end buckets,
      case when p_range='24h' then interval '1 hour' else interval '1 day' end step
  ), series as (
    select date_trunc(unit,now() at time zone 'Asia/Riyadh') - n*step as start_at, step
    from config cross join lateral generate_series(0,buckets-1) n
  ), stats as (
    select start_at, coalesce(sum(views),0) as views
    from series left join public.home_views on hour_at >= (start_at at time zone 'Asia/Riyadh')
      and hour_at < ((start_at+step) at time zone 'Asia/Riyadh')
    group by start_at
  )
  select jsonb_build_object('total',(select coalesce(sum(views),0) from public.home_views),
    'points',jsonb_agg(jsonb_build_object('time', start_at at time zone 'Asia/Riyadh', 'views', views) order by start_at))
  from stats;
$$;
revoke all on function public.record_home_view(), public.home_traffic(text), public.connect_claim(uuid,text,text,text)
  from public,anon,authenticated;
grant execute on function public.record_home_view(), public.home_traffic(text), public.connect_claim(uuid,text,text,text)
  to service_role;
