import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import PostalMime from 'postal-mime';
import core from '../mail-core.js';
import { attachmentImageType, mailImageSource, quoteParts, safeMailUrl, validOutgoingHtml } from '../mail-format.js';
import { gmailMailQuery, hasMailSearch, matchesMailSearch, normalizeMailSearch, parseMailSearch } from '../mail-search.js';

test('search combines visible filters, phrases, and Gmail operators', () => {
  const search = parseMailSearch('from:billing "repair kit" has:attachment is:read', { to: 'owner', after: '2026-11-23', starred: true });
  assert.deepEqual(search.terms, ['repair kit']);
  assert.equal(search.from, 'billing');
  assert.equal(search.unread, false);
  assert.match(gmailMailQuery(search), /"repair kit" from:"billing" to:"owner" after:\d+ has:attachment is:starred is:read/);
  const message = { from: 'Billing team', to: 'Owner@example.test', subject: 'Notice', body: 'Your repair kit is ready.',
    date: Date.parse(search.after), hasAttachments: true, starred: true, unread: false };
  assert.equal(matchesMailSearch(message, search), true);
  assert.equal(matchesMailSearch({ ...message, body: 'An unrelated body.' }, search), false);
  assert.throws(() => parseMailSearch('after:2026-02-30'), /valid date/);
  assert.throws(() => parseMailSearch('a b c d e f g h i j k l m'), /12 search terms/);
});

test('plain replies keep separate quotes and a nested quote with wrapped attribution', () => {
  const parsed = quoteParts('Reply\n\nOn Saturday, Alex\nwrote:\n> Previous\n> On Friday, Pat wrote:\n> > Original\n\nCurrent note\n\nOn Thursday, Lee wrote:\n> Second quote');
  assert.equal(parsed[0].trim(), 'Reply');
  assert.equal(parsed[1].title, 'On Saturday, Alex wrote:');
  assert.equal(parsed[1].parts[0], 'Previous');
  assert.deepEqual(parsed[1].parts[1], { title: 'On Friday, Pat wrote:', parts: ['Original'] });
  assert.equal(parsed[2].trim(), 'Current note');
  assert.deepEqual(parsed[3], { title: 'On Thursday, Lee wrote:', parts: ['Second quote'] });
});

test('email hyperlinks and composed markup use the supported format', () => {
  assert.equal(safeMailUrl('https://example.test/path?a=1&b=2'), 'https://example.test/path?a=1&b=2');
  assert.equal(safeMailUrl('mailto:writer@example.test'), 'mailto:writer@example.test');
  assert.equal(safeMailUrl('ftp://example.test/'), null);
  assert.equal(safeMailUrl('https://login@example.test/'), null);
  assert.equal(validOutgoingHtml('<div>Hello <b>Ethan</b><br><a href="https://example.test/?a=1&amp;b=2">Visit</a></div>'), true);
  assert.equal(validOutgoingHtml('<span style="color:red">Text</span>'), false);
  assert.equal(validOutgoingHtml('<p><b>Unbalanced</p>'), false);
});

test('image sources distinguish embedded rasters from remote requests', () => {
  const cid = 'cid:Photo%40example.test';
  assert.deepEqual(mailImageSource(cid), { kind: 'cid', id: 'Photo@example.test' });
  const data = 'data:image/png;base64,aGk=';
  assert.deepEqual(mailImageSource(data), { kind: 'data', url: data });
  const remote = 'https://example.test/banner.png';
  assert.deepEqual(mailImageSource(remote), { kind: 'remote', url: remote });
  for (const source of ['cid:bad%Z0', 'http://example.test/banner.png', 'https://secret@example.test/a.png',
    '//example.test/banner.png', 'data:image/svg+xml;base64,aGk=', 'javascript:alert(1)', 'blob:https://example.test/image']) {
    assert.equal(mailImageSource(source), null);
  }
  assert.equal(attachmentImageType({ name: 'Image.JPG', type: 'application/octet-stream' }), 'image/jpeg');
  assert.equal(attachmentImageType({ name: 'image.png', type: 'image/svg+xml' }), null);
  assert.equal(validOutgoingHtml('<img src="https://example.test/p.png">'), false);
});

test('Gmail rich mail preserves the plain alternative, Unicode, and attachments', async () => {
  const html = '<div><b>مرحبًا</b> <a href="https://example.test/">Example</a></div>';
  const message = await PostalMime.parse(core.decode(core.mime({
    from: 'sender@example.test', to: 'reader@example.test', subject: 'Formatted message',
    text: 'مرحبًا Example', html, files: [{ name: 'note.txt', type: 'text/plain', content: 'aGk=' }]
  })));
  assert.equal(message.text.trim(), 'مرحبًا Example');
  assert.equal(message.html.trim(), html);
  assert.equal(message.attachments[0].filename, 'note.txt');
});

test('domain endpoint routes indexed search and preserves formatting on send', async () => {
  const owner = '5922fd59-f07a-4ec9-8939-abc615b7c640';
  const email = 'mqmrpc@gmail.com';
  const token = 'fixture.' + Buffer.from(JSON.stringify({
    sub: owner, aal: 'aal2', amr: [{ method: 'password' }, { method: 'totp' }]
  })).toString('base64url') + '.fixture';
  let receive, stored, provider, query;
  const claims = new Map();
  let sends = 0, failFinalize = false;
  const db = {
    auth: { getUser: async () => ({ data: { user: { id: owner, email, app_metadata: { role: 'admin' } } } }) },
    rpc: async (name, args) => {
      if (name === 'mail_draft_secret') return { data: 'fixture-draft-secret-fixture-only' };
      if (name === 'mail_reserve_send') {
        if (!claims.has(args.p_id)) claims.set(args.p_id, { request_hash: args.p_hash, created_at: new Date().toISOString(), state: 'pending' });
        return { data: claims.get(args.p_id) };
      }
      if (name === 'mail_finalize_send') {
        if (failFinalize) return { error: true };
        stored = args.p_message;
        return {};
      }
      query = { name, args };
      return { data: [{ id: 'fixture', sender: 'fixture@example.test', recipients: ['reader@example.test'], subject: 'Notice', body_preview: 'Sample', unread: false }] };
    },
    from: table => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { address: 'fixture@example.test' } }) }) }),
      update: values => ({ eq: (_key, id) => ({ neq: async () => { Object.assign(claims.get(id), values); } }) })
    })
  };
  const runtime = { env: { get: () => 'fixture' }, serve: handler => { receive = handler; } };
  const request = async (_url, options) => {
    provider = JSON.parse(options.body);
    sends++;
    return Response.json({ id: 'fixture-id' });
  };
  const source = readFileSync(new URL('../mail-domain.ts', import.meta.url), 'utf8').replace(/^import .*;\r?\n/gm, '');
  new Function('Deno', 'createClient', 'validOutgoingHtml', 'hasMailSearch', 'normalizeMailSearch', 'fetch', stripTypeScriptTypes(source))
    (runtime, () => db, validOutgoingHtml, hasMailSearch, normalizeMailSearch, request);
  const send = values => receive(new Request('https://example.test', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token },
    body: JSON.stringify({
      action: 'send', idempotencyKey: crypto.randomUUID(), from: 'fixture@example.test',
      to: 'reader@example.test', subject: 'Formatting', text: 'Hello Ethan', ...values
    })
  }));
  const html = '<p>Hello <b>Ethan</b></p>';
  assert.equal((await send({ html })).status, 200);
  assert.equal(provider.html, html);
  assert.equal(stored.html, html);
  assert.equal(stored.text, 'Hello Ethan');
  assert.equal((await send({})).status, 200);
  assert.equal(Object.hasOwn(provider, 'html'), false);
  assert.equal(stored.html, '');
  const files = [{ name: 'valid.bin', content: Buffer.alloc(10 * 1024 * 1024, 5).toString('base64') }];
  assert.equal((await send({ files })).status, 200);
  assert.equal(provider.attachments[0].content.length, files[0].content.length);
  const reply = { idempotencyKey: crypto.randomUUID(), replyId: '<parent@example.test>', replyReferences: '<old@example.test>' };
  failFinalize = true;
  assert.equal((await send(reply)).status, 503);
  assert.deepEqual(provider.headers, { 'In-Reply-To': reply.replyId, References: reply.replyReferences + ' ' + reply.replyId });
  const count = sends;
  failFinalize = false;
  assert.equal((await send(reply)).status, 200);
  assert.equal(sends, count);
  const search = await send({ action: 'list', folder: 'ARCHIVE', criteria: { terms: ['  inside body  '], unread: false, attachments: true } });
  assert.equal(search.status, 200);
  assert.deepEqual(query, { name: 'mail_search', args: { p_folder: 'ARCHIVE', p_filters: { terms: ['inside body'], unread: false, attachments: true }, p_cursor_date: null, p_cursor_id: null } });
  assert.equal((await search.json()).messages[0].subject, 'Notice');
  const date = '2026-11-29T10:15:00.123986+00:00';
  const next = await send({ action: 'list', cursor: { id: crypto.randomUUID(), date } });
  assert.equal(next.status, 200);
  assert.equal(query.args.p_cursor_date, date);
  const key = await (await send({ action: 'draft-key' })).json();
  assert.equal(Buffer.from(key.key, 'base64').length, 32);
  assert.deepEqual(await (await send({ action: 'draft-key' })).json(), key);
  assert.equal((await receive(new Request('https://example.test', {
    method: 'POST', body: JSON.stringify({ action: 'draft-key' })
  }))).status, 401);
});
