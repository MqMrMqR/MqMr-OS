-- These credentials are scoped to downloads. They never create an Auth identity.
create table public.connect_accounts (
  id uuid primary key default gen_random_uuid(),
  email text unique not null check (email = lower(trim(email)) and length(email) between 3 and 254),
  password_hash text not null,
  enabled boolean not null default true,
  failed int not null default 0,
  retry_at timestamptz,
  session_hash text unique,
  expires_at timestamptz
);
alter table public.connect_accounts enable row level security;
revoke all on public.connect_accounts from public, anon, authenticated;
grant select, insert, update, delete on public.connect_accounts to service_role;
create policy connect_service_only on public.connect_accounts for all to service_role
  using (true) with check (true);

create function public.connect_password(p_email text, p_password text, p_id uuid default null)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  result uuid;
  hashed text;
begin
  if length(trim(p_password)) < 12 or octet_length(p_password) > 72 then
    raise exception 'Invalid password length';
  end if;
  hashed := extensions.crypt(p_password, extensions.gen_salt('bf', 11));
  if p_id is null then
    insert into public.connect_accounts(email, password_hash)
    values (p_email, hashed) returning id into result;
  else
    update public.connect_accounts set password_hash = hashed, session_hash = null,
      expires_at = null, failed = 0, retry_at = null where id = p_id returning id into result;
  end if;
  return result;
end $$;

create function public.connect_login(p_email text, p_password text, p_hash text)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  account public.connect_accounts%rowtype;
begin
  if octet_length(p_password) > 72 or p_password is null or p_hash !~ '^[a-f0-9]{64}$' then
    return false;
  end if;
  -- Serialize attempts and credential changes for just this account.
  select * into account from public.connect_accounts where email = p_email for update;
  if not found or not account.enabled or account.retry_at > now() then return false; end if;
  if extensions.crypt(p_password, account.password_hash) <> account.password_hash then
    update public.connect_accounts set
      failed = case when failed >= 4 then 0 else failed + 1 end,
      retry_at = case when failed >= 4 then now() + interval '15 minutes' end
      where id = account.id;
    return false;
  end if;
  update public.connect_accounts set session_hash = p_hash, expires_at = now() + interval '1 hour',
    failed = 0, retry_at = null where id = account.id;
  return true;
end $$;

revoke all on function public.connect_login(text,text,text), public.connect_password(text,text,uuid)
  from public, anon, authenticated;
grant execute on function public.connect_login(text,text,text), public.connect_password(text,text,uuid)
  to service_role;
