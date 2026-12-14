-- Limits count logical inbound payload bytes, including base64 attachments.
-- Adjust the singleton limits to fit the project's storage allowance.
create table private.inbox_usage (
  singleton boolean primary key default true check(singleton),
  messages bigint not null,
  stored_bytes bigint not null,
  message_limit bigint not null default 10000,
  byte_limit bigint not null default 134217728
);
create table private.delivery_windows (
  scope text primary key,
  window_start timestamptz not null,
  deliveries int not null,
  raw_bytes bigint not null
);
create index delivery_windows_expiry on private.delivery_windows(window_start);
revoke all on private.inbox_usage,private.delivery_windows from public,anon,authenticated;
grant select,update on private.inbox_usage to service_role;
grant select,insert,update,delete on private.delivery_windows to service_role;

create function private.message_bytes(m public.mail_messages) returns bigint
language sql immutable set search_path='' as $$
  select octet_length(jsonb_build_array(m.provider_id, m.sender, m.recipients, m.reply_to,
    m.subject, m.text_body, m.html_body, m.attachments, m.message_id, m.mail_references)::text)::bigint
$$;

-- Bootstrap and install accounting in the same transaction.
lock table public.mail_messages in share row exclusive mode;
insert into private.inbox_usage(messages,stored_bytes)
  select count(*),coalesce(sum(private.message_bytes(m)),0)
    from public.mail_messages m where direction='inbound';

create function private.inbox_accounting() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
  delta bigint := 0;
  n int := 0;
begin
  if tg_op <> 'INSERT' and old.direction='inbound' then
    delta := -private.message_bytes(old);
    n := -1;
  end if;
  if tg_op <> 'DELETE' and new.direction='inbound' then
    delta := delta + private.message_bytes(new);
    n := n + 1;
  end if;
  if n=0 and delta=0 then return null; end if;
  update private.inbox_usage set messages=messages+n,stored_bytes=stored_bytes+delta
    where singleton and (n<=0 or messages+n<=message_limit)
      and (delta<=0 or stored_bytes+delta<=byte_limit);
  if not found then raise exception 'Inbox capacity reached' using errcode='MQ001'; end if;
  return null;
end $$;

-- AFTER INSERT counts only newly accepted rows, never ignored duplicate deliveries.
create trigger inbound_capacity after insert or delete or update of direction, sender, recipients,
  reply_to, subject, text_body, html_body, attachments, message_id, mail_references
  on public.mail_messages for each row execute function private.inbox_accounting();

create function public.mail_admit(p_provider text,p_sender text,p_recipient text,p_bytes int)
returns text language plpgsql security invoker set search_path='' as $$
declare
  current_window timestamptz := date_trunc('hour',now());
  quota record;
begin
  if p_bytes is null or p_bytes not between 1 and 10485760 then return 'limited'; end if;
  if exists(select 1 from public.mail_messages where provider_id=p_provider) then return 'duplicate'; end if;
  if not exists(select 1 from private.inbox_usage
      where messages < message_limit and stored_bytes < byte_limit) then return 'limited'; end if;

  -- Global first, so arbitrary sender names cannot cause unbounded counter growth.
  for quota in select * from (values
      (1,'inbox',200,50331648),
      (2,'to:' || md5(lower(p_recipient)),100,33554432),
      (3,'from:' || md5(lower(p_sender)),30,20971520)
    ) as limits(priority,scope,max_messages,max_bytes) order by priority
  loop
    insert into private.delivery_windows as w values(quota.scope,current_window,1,p_bytes)
      on conflict(scope) do update set
        window_start=current_window,
        deliveries=case when w.window_start < current_window then 1 else w.deliveries+1 end,
        raw_bytes=case when w.window_start < current_window then p_bytes else w.raw_bytes+p_bytes end
      where w.window_start < current_window or
        (w.window_start=current_window and w.deliveries<quota.max_messages and w.raw_bytes+p_bytes<=quota.max_bytes);
    if not found then raise exception 'Delivery quota reached' using errcode='MQ002'; end if;
  end loop;
  delete from private.delivery_windows where window_start < current_window;
  return 'accepted';
exception when sqlstate 'MQ002' then
  -- Roll back earlier debits if a narrower limit refused this message.
  return 'limited';
end $$;
revoke all on function public.mail_admit(text,text,text,int),private.message_bytes(public.mail_messages),
  private.inbox_accounting() from public,anon,authenticated;
grant execute on function public.mail_admit(text,text,text,int),private.message_bytes(public.mail_messages),
  private.inbox_accounting() to service_role;

-- Keep full-body search. Index ordinary messages only. The second branch
-- evaluates long messages on demand without maintaining oversized GIN entries.
drop index public.mail_messages_search_text;
do $index$
declare extension_schema text;
begin
  select n.nspname into strict extension_schema from pg_catalog.pg_extension e
    join pg_catalog.pg_namespace n on n.oid = e.extnamespace where e.extname = 'pg_trgm';
  execute pg_catalog.format(
    'create index mail_messages_search_text on public.mail_messages using gin (private.mail_search_text(subject, sender, recipients, text_body, html_body) %I.gin_trgm_ops) where octet_length(text_body)+octet_length(html_body)+octet_length(subject)+octet_length(sender) <= 32768',
    extension_schema);
end
$index$;

create or replace function public.mail_search(p_folder text, p_filters jsonb, p_cursor_date timestamptz default null, p_cursor_id uuid default null)
returns table (id uuid, sender text, recipients text[], subject text, body_preview text, unread boolean, starred boolean, created_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  select m.id, m.sender, m.recipients, m.subject,
    case when m.body_preview <> '' then m.body_preview else left(private.mail_search_text('', '', '{}', '', m.html_body), 150) end,
    m.unread, m.starred, m.created_at
  from (
    select * from public.mail_messages where octet_length(text_body)+octet_length(html_body)+octet_length(subject)+octet_length(sender) <= 32768
    union all
    select * from public.mail_messages where not (octet_length(text_body)+octet_length(html_body)+octet_length(subject)+octet_length(sender) <= 32768)
  ) as m
  where m.trash = (p_folder = 'TRASH')
    and (p_folder <> 'SENT' or m.direction = 'outbound')
    and (p_folder <> 'STARRED' or m.starred)
    and (p_folder <> 'INBOX' or (m.direction = 'inbound' and not m.archived))
    and (p_cursor_date is null or (m.created_at, m.id) < (p_cursor_date, p_cursor_id))
    and (p_filters->>'after' is null or m.created_at >= (p_filters->>'after')::timestamptz)
    and (p_filters->>'before' is null or m.created_at < (p_filters->>'before')::timestamptz)
    and (p_filters->>'unread' is null or m.unread = (p_filters->>'unread')::boolean)
    and (p_filters->>'starred' is distinct from 'true' or m.starred)
    and (p_filters->>'attachments' is distinct from 'true' or m.attachments <> '[]'::jsonb)
    and (p_filters->>'from' is null or m.sender ilike private.mail_search_pattern(p_filters->>'from'))
    and (p_filters->>'to' is null or exists (select 1 from unnest(m.recipients) r(address)
      where r.address ilike private.mail_search_pattern(p_filters->>'to')))
    and (p_filters->>'subject' is null or m.subject ilike private.mail_search_pattern(p_filters->>'subject'))
    and (p_filters->'terms'->>0 is null or private.mail_search_text(m.subject, m.sender, m.recipients, m.text_body, m.html_body)
      ilike private.mail_search_pattern(p_filters->'terms'->>0))
    and not exists (select 1 from jsonb_array_elements_text(coalesce(p_filters->'terms', '[]'::jsonb)) with ordinality t(term, position)
      where t.position > 1 and private.mail_search_text(m.subject, m.sender, m.recipients, m.text_body, m.html_body)
        not ilike private.mail_search_pattern(t.term))
  order by m.created_at desc, m.id desc
  limit 26
$$;
