-- Keep summaries bounded, even when the match is deep in the body.
create function private.mail_excerpt(body text,terms jsonb)
returns text language sql immutable strict parallel safe set search_path='' as $$
  select case when pos>22 then '…' else '' end || substr(body,greatest(1,pos-20),150)
  from (select coalesce(min(nullif(strpos(lower(body),lower(value)),0)),1) pos
        from jsonb_array_elements_text(terms)) hits
$$;
revoke all on function private.mail_excerpt(text,jsonb) from public,anon,authenticated;
grant execute on function private.mail_excerpt(text,jsonb) to service_role;

create or replace function public.mail_search(p_folder text, p_filters jsonb, p_cursor_date timestamptz default null, p_cursor_id uuid default null)
returns table (id uuid, sender text, recipients text[], subject text, body_preview text, unread boolean, starred boolean, created_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  select m.id, m.sender, m.recipients, m.subject,
    case when p_filters->'terms'->>0 is not null then
      private.mail_excerpt(private.mail_search_text('', '', '{}', m.text_body, m.html_body),p_filters->'terms')
    when m.body_preview <> '' then m.body_preview else left(private.mail_search_text('', '', '{}', '', m.html_body), 150) end,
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
