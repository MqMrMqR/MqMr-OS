import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../supabase/functions/device-sessions/session.mjs';
import proxy from '../deployment/device-session-worker.mjs';
import { rememberedOwnerClient } from '../device-client.js';

const signingKeys = await crypto.subtle.generateKey({name:'ECDSA', namedCurve:'P-256'}, true, ['sign','verify']);
const pub = Buffer.from(await crypto.subtle.exportKey('spki',signingKeys.publicKey)).toString('base64');
async function signed(request, config, context) {
  const route = new URL(request.url).pathname.split('/').pop();
  if (['social','view','connect'].includes(route)) {
    const stamp = String(Date.now());
    const bytes = new TextEncoder().encode([route,stamp,await request.clone().text()].join('\n'));
    const sig = await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'}, signingKeys.privateKey, bytes);
    request.headers.set('X-Mqr-Proof',Buffer.from(sig).toString('base64'));
    request.headers.set('X-Mqr-Time',stamp);
  }
  return worker.fetch(request,config,context);
}

const env = {
  PROXY_PUBLIC_KEY: pub,
  SITE_ORIGIN: 'https://profile.example.test',
  SUPABASE_URL: 'https://auth.example.test',
  SUPABASE_PUBLISHABLE_KEY: 'public-fixture',
  SUPABASE_SERVICE_ROLE_KEY: 'server-fixture',
  DEVICE_ENCRYPTION_KEY: Buffer.alloc(32, 47).toString('base64')
};
const owner = '5922fd59-f07a-4ec9-8939-abc615b7c640';
const email = 'mqmrpc@gmail.com';
const upstreamUser = { id: owner, email, app_metadata: { role: 'admin' } };
const originalFetch = globalThis.fetch;
const now = Math.floor(Date.now() / 1000);

function accessToken({ expiration = now + 1200, totp = now, aal = 'aal2', session = 'mock-session' } = {}) {
  const claims = { sub: owner, email, app_metadata: { role: 'admin' }, exp: expiration, aal, session_id: session,
    amr: [{ method: 'password', timestamp: now }, { method: 'totp', timestamp: totp }] };
  return 'fixture.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture';
}

afterEach(() => { globalThis.fetch = originalFetch; });

test('remembered Inbox opens with the authenticated first page in one request', async () => {
  const requests = [];
  const firstPage = { messages: [{ id: 'sample' }], next: null };
  globalThis.fetch = async (url, input) => {
    requests.push(url);
    assert.equal(input.credentials, 'same-origin');
    assert.deepEqual(JSON.parse(input.body), { action: 'list', folder: 'INBOX' });
    return Response.json(firstPage);
  };
  const client = await rememberedOwnerClient({ preloadInbox: true });
  assert.equal(client.remembered, true);
  assert.deepEqual(client.initialInbox, firstPage);
  assert.deepEqual(requests, ['api/device-session/mail']);
});

test('Inbox rejects expired remembered access and can recover from a mailbox service interruption', async () => {
  globalThis.fetch = async () => Response.json({ error: 'Sign in' }, { status: 401 });
  assert.equal(await rememberedOwnerClient({ preloadInbox: true }), null);
  const requests = [];
  globalThis.fetch = async url => {
    requests.push(url);
    return url.endsWith('/status')
      ? Response.json({ remembered: true })
      : Response.json({ error: 'Service unavailable' }, { status: 503 });
  };
  const client = await rememberedOwnerClient({ preloadInbox: true });
  assert.equal(client.remembered, true);
  assert.equal(client.initialInbox, undefined);
  assert.deepEqual(requests, ['api/device-session/mail', 'api/device-session/status']);
});

test('same-origin proxy forwards only the private session cookie and preserves its flags', async () => {
  const cookie = '__Host-mqr-device=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Strict';
  globalThis.fetch = async (url, input) => {
    assert.match(url, /\/functions\/v1\/device-sessions\/lock$/);
    assert.equal(input.redirect, 'manual');
    assert.equal(input.headers.get('cookie'), '__Host-mqr-device=fixture');
    assert.equal(await new Response(input.body).text(), '{}');
    const headers = new Headers();
    headers.append('Set-Cookie', '__other=unrelated; Path=/');
    headers.append('Set-Cookie', cookie);
    return Response.json({ locked: true }, { headers });
  };
  const result = await proxy.fetch(new Request('https://mqmr.bio/api/device-session/lock', {
    method: 'POST', body: '{}', headers: { Cookie: 'other=private; __Host-mqr-device=fixture' }
  }));
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('set-cookie'), cookie);
  assert.equal(result.headers.get('cache-control'), 'no-store');
});

test('same-origin proxy rejects redirects without forwarding their destination', async () => {
  globalThis.fetch = async () => Response.redirect('https://unrelated.example.test/', 307);
  const result = await proxy.fetch(new Request('https://mqmr.bio/api/device-session/status'));
  assert.equal(result.status, 502);
  assert.equal(result.headers.get('location'), null);
});

test('the proxy redirects cleartext navigation and rejects cleartext form submissions', async () => {
  globalThis.fetch = async () => { assert.fail('Cleartext must not be forwarded'); };
  const result = await proxy.fetch(new Request('http://www.mqmr.bio/Stealth/?connect=1'));
  assert.equal(result.status, 308);
  assert.equal(result.headers.get('location'), 'https://mqmr.bio/Stealth/?connect=1');
  const post = await proxy.fetch(new Request('http://mqmr.bio/api/device-session/connect', {method:'POST'}));
  assert.equal(post.status, 400);
});

test('private pages receive frame protections without replacing the origin CSP', async () => {
  globalThis.fetch = async () => new Response('page fixture', { headers: { 'Content-Security-Policy': "base-uri 'none'" } });
  const result = await proxy.fetch(new Request('https://mqmr.bio/inbox.html?fixture=1'));
  assert.equal(await result.text(), 'page fixture');
  assert.equal(result.headers.get('x-frame-options'), 'DENY');
  assert.equal(result.headers.get('strict-transport-security'), 'max-age=604800');
  assert.equal(result.headers.get('content-security-policy'), "base-uri 'none', frame-ancestors 'none'");
});

test('remembered devices require MFA, encrypt tokens, proxy authorized mail, and revoke access', async () => {
  const rows = new Map();
  const ownerToken = accessToken();
  const nearExpiryToken = accessToken({ expiration: now + 15 });
  const refreshedToken = accessToken({ totp: now - 900 });
  const oldToken = accessToken({ totp: now - 900, session: 'old-sign-in' });
  const passwordToken = accessToken({ aal: 'aal1' });
  const pending = [];
  let refreshCount = 0;
  let acceptedMail = 0;
  let profileRevision = 8;
  globalThis.fetch = async (target, request) => {
    const url = new URL(target);
    assert.equal(url.origin, env.SUPABASE_URL);
    const body = request.body && JSON.parse(request.body);
    const token = request.headers.Authorization;
    if (url.pathname === '/auth/v1/user') {
      return [ownerToken, oldToken, passwordToken].some(value => token === 'Bearer ' + value)
        ? Response.json(upstreamUser) : Response.json({}, { status: 401 });
    }
    if (url.pathname === '/auth/v1/token') {
      refreshCount++;
      assert.equal(token, undefined);
      const sessions = {
        'first-refresh': { access_token: nearExpiryToken, refresh_token: 'rotated-refresh' },
        'rotated-refresh': { access_token: refreshedToken, refresh_token: 'latest-refresh' },
        'unrelated-refresh': { access_token: accessToken({ session: 'unrelated' }), refresh_token: 'unrelated-rotated' }
      };
      return Response.json(sessions[body.refresh_token] || {}, { status: sessions[body.refresh_token] ? 200 : 400 });
    }
    if (url.pathname === '/functions/v1/mail-domain') {
      assert.equal(token, 'Bearer ' + refreshedToken);
      assert.deepEqual(body, { action: 'list', folder: 'INBOX' });
      acceptedMail++;
      return Response.json({ messages: [] });
    }
    if (url.pathname === '/rest/v1/profile_homepage') {
      assert.equal(token, 'Bearer ' + refreshedToken);
      assert.deepEqual(body, { payload: { showSemicolon: false } });
      assert.equal(request.method, 'PATCH');
      return Response.json(url.searchParams.get('revision') === 'eq.' + profileRevision
        ? [{ revision: ++profileRevision }] : []);
    }
    assert.equal(url.pathname, '/rest/v1/device_sessions');
    assert.equal(token, 'Bearer server-fixture');
    if (request.method === 'POST') {
      const row = { ...body, id: crypto.randomUUID(), credential_version: crypto.randomUUID(),
        last_seen_at: new Date().toISOString(), refresh_until: null };
      rows.set(row.id, row);
      return Response.json([row]);
    }
    const select = url.searchParams.get('select')?.split(',');
    const matching = [...rows.values()].filter(row =>
      [...url.searchParams].every(([key, filter]) => {
        if (key === 'or') return !row.refresh_until || Date.parse(row.refresh_until) < Date.now();
        if (filter.startsWith('eq.')) return String(row[key]) === filter.slice(3);
        if (filter.startsWith('gt.')) return Date.parse(row[key]) > Date.parse(filter.slice(3));
        if (filter.startsWith('lte.')) return Date.parse(row[key]) <= Date.parse(filter.slice(4));
        return true;
      })
    );
    if (request.method === 'PATCH') matching.forEach(row => Object.assign(row, body));
    if (request.method === 'DELETE') matching.forEach(row => rows.delete(row.id));
    return Response.json(select
      ? matching.map(row => Object.fromEntries(select.map(key => [key, row[key]])))
      : matching);
  };

  function hit(route, { cookie, token, body, origin = env.SITE_ORIGIN } = {}) {
    const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0' };
    if (cookie) headers.Cookie = cookie;
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) Object.assign(headers, { Origin: origin, 'Content-Type': 'application/json' });
    return worker.fetch(new Request(env.SITE_ORIGIN + '/api/device-session/' + route, {
      headers, method: body === undefined ? 'GET' : 'POST', body: JSON.stringify(body)
    }), env, { waitUntil: task => pending.push(task) });
  }

  assert.equal((await hit('status')).status, 401);
  assert.equal((await hit('capability')).status, 200);
  assert.equal((await hit('remember', { token: ownerToken, body: {}, origin: 'https://elsewhere.example.test' })).status, 403);
  assert.equal((await hit('remember', { token: passwordToken, body: { refreshToken: 'first-refresh' } })).status, 403);
  assert.equal((await hit('remember', { token: oldToken, body: { refreshToken: 'first-refresh' } })).status, 403);
  assert.equal(refreshCount, 0);
  assert.equal((await hit('remember', { token: ownerToken, body: { refreshToken: 'unrelated-refresh' } })).status, 403);
  const response = await hit('remember', { token: ownerToken, body: { refreshToken: 'first-refresh' } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { remembered: true });
  const setCookie = response.headers.get('Set-Cookie');
  assert.match(setCookie, /^__Host-mqr-device=[\w-]{43}; Max-Age=1209600; Path=\/; Secure; HttpOnly; SameSite=Strict$/);
  const cookie = setCookie.split(';')[0];
  const [row] = rows.values();
  assert.match(row.cookie_hash, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(row).includes(cookie.split('=')[1]));
  assert.ok(!JSON.stringify(row).includes('rotated-refresh'));
  assert.equal(row.label, 'Chrome · Windows');

  const concurrent = await Promise.all([hit('status', { cookie }), hit('status', { cookie })]);
  assert.deepEqual(concurrent.map(result => result.status), [200, 200]);
  assert.equal(refreshCount, 3);
  const listing = await hit('devices', { cookie });
  const { devices: [device] } = await listing.json();
  assert.deepEqual(Object.keys(device).sort(), ['current', 'expires_at', 'id', 'label', 'last_seen_at']);
  assert.equal(device.current, true);
  assert.equal((await hit('mail', { cookie, body: { action: 'list', folder: 'INBOX' } })).status, 200);
  const profile = { revision: 8, payload: { showSemicolon: false } };
  assert.equal((await hit('profile', { body: profile })).status, 401);
  assert.deepEqual(await (await hit('profile', { cookie, body: profile })).json(), { revision: 9 });
  assert.equal((await hit('profile', { cookie, body: profile })).status, 409);
  assert.equal((await hit('revoke', { cookie, body: { id: row.id } })).status, 403);
  const removed = await hit('revoke', { cookie, token: ownerToken, body: { id: row.id } });
  assert.equal(removed.status, 200);
  assert.match(removed.headers.get('Set-Cookie'), /Max-Age=0/);
  assert.equal((await hit('mail', { cookie, body: { action: 'list', folder: 'INBOX' } })).status, 401);
  assert.equal(acceptedMail, 1);

  const again = await hit('remember', { token: ownerToken, body: { refreshToken: 'first-refresh' } });
  const secondCookie = again.headers.get('Set-Cookie').split(';')[0];
  const [expired] = rows.values();
  expired.expires_at = new Date(Date.now() - 1000).toISOString();
  assert.equal((await hit('status', { cookie: secondCookie })).status, 401);
  assert.equal((await hit('lock', { cookie: secondCookie, body: {} })).status, 200);
  await Promise.all(pending);
  assert.equal(rows.size, 0);
});

test('Connect scopes lists and transfers to each guest, separately from MFA administration', async () => {
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  let reserved = false;
  let receipt, confirmed=0;
  const material=crypto.getRandomValues(new Uint8Array(44));
  let reads = 0;
  const folders = new Map(ids.map(id => [id, []]));
  const sessions = new Map();
  const storage = {
    async createSignedUploadUrl(path) {
      const [id, name] = path.split('/');
      folders.get(id).push({ name, metadata: { size: 123 } });
      return { data: { signedUrl: 'https://storage.example.test/' + path } };
    },
    async list(id) { return { data: folders.get(id) }; },
    async download(path) {
      reads++;
      assert.ok(!reserved);
      const [id, key] = path.split('/');
      if (!folders.get(id)?.some(item => item.name === key)) return { error: true };
      return { data: new Blob([id]) };
    }
  };
  const client = {
    storage: { from: () => storage, getBucket: async () => ({ data: { public: false } }) },
    rpc(name, args) {
      if (name === 'inbox_quota') return { data: { storageMiB:128 } };
      if (name === 'set_inbox_quota') return { data: { storageMiB:args.p_mib } };
      if (name === 'site_health') return {data:{inbound:null,outbound:null,errors:[]}};
      if (name === 'admin_summary') return { data: { events: [] } };
      if (name === 'mail_timeline') return { data: [{ id: args.p_id }] };
      if (name==='connect_delivery_step') {
        assert.equal(sessions.get(args.p_session),args.p_id);
        if (args.p_step==='begin') return {data:reserved?null:'ready'};
        if (args.p_step==='seal') { receipt=args.p_value; return {data:'sealed'}; }
        if (args.p_step==='confirm') {
          if (args.p_value!==receipt) return {data:null};
          confirmed++;
        }
        return {data:Buffer.from(material).toString('base64')};
      }
      assert.equal(name, 'connect_login');
      const id = ids[Number(args.p_email[0])];
      sessions.set(args.p_hash, id);
      return { data: true };
    },
    from(table) {
      if (table === 'connect_files') return {
        insert() { return { data: true }; }, select() { return this; }, eq() { return this; },
        in() { return { data: [] }; }, maybeSingle() { return { data: null }; }
      };
      const query = {};
      return {
        select() { return this; },
        eq(key, value) { query[key] = value; return this; },
        gt(key) { assert.equal(key, 'expires_at'); return this; },
        maybeSingle() {
          if (query.session_hash) assert.equal(query.enabled, true);
          const id = query.id || sessions.get(query.session_hash);
          return { data: id && { id } };
        }
      };
    }
  };
  globalThis.fetch = async () => Response.json(upstreamUser);
  const hit = (body, jwt, admin = false) => signed(new Request(env.SITE_ORIGIN + '/api/device-session/connect' + (admin ? '-admin' : ''), {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Origin: env.SITE_ORIGIN,
      ...(jwt && { Authorization: 'Bearer ' + jwt }) }
  }), { ...env, connectClient: async () => client }, {});
  assert.equal((await hit({ op: 'accounts' }, null, true)).status, 401);
  assert.equal((await hit({ op: 'accounts' }, accessToken({ aal: 'aal1' }), true)).status, 401);
  for (const op of ['timeline','overview','inbox-quota','set-inbox-quota','health','welcome']) {
    assert.equal((await hit({ op, id: ids[0] }, null, true)).status,401);
    assert.equal((await hit({ op, id: ids[0] }, accessToken({ aal:'aal1' }),true)).status,401);
  }
  assert.deepEqual(await (await hit({op:'health'},accessToken(),true)).json(),
    {inbound:null,outbound:null,errors:[],storage:true});
  assert.deepEqual(await (await hit({op:'overview'},accessToken(),true)).json(),{events:[]});
  assert.deepEqual(await (await hit({op:'timeline',id:ids[0]},accessToken(),true)).json(),{messages:[{id:ids[0]}]});
  assert.equal((await hit({op:'timeline',id:'invalid'},accessToken(),true)).status,400);
  assert.equal((await (await hit({op:'inbox-quota'},accessToken(),true)).json()).storageMiB,128);
  const limits = {op:'set-inbox-quota',messageLimit:1000,storageMiB:12,revision:1};
  assert.equal((await hit({...limits,storageMiB:1.5},accessToken(),true)).status,400);
  assert.equal((await (await hit(limits,accessToken(),true)).json()).storageMiB,12);
  const tokens = [];
  for (const [i, id] of ids.entries()) {
    const upload = await hit({ op: 'upload', id, name: 'ملف ' + i + '.txt', size: 123 }, accessToken(), true);
    assert.equal(upload.status, 200);
    const { token } = await (await hit({ op: 'login', email: i + '@example.test', password: 'fixture' })).json();
    tokens.push(token);
  }
  for (const [i, token] of tokens.entries()) {
    const other = ids[1 - i];
    const { files } = await (await hit({ op: 'list', token, id: other })).json();
    assert.deepEqual(files.map(f => f.name), ['ملف ' + i + '.txt']);
    const body={op:'transfer',key:files[0].key,token,offset:0,attempt:crypto.randomUUID()};
    const initial = new Uint8Array(await (await hit(body)).arrayBuffer());
    const rest = new Uint8Array(await (await hit({...body,offset:8})).arrayBuffer());
    assert.deepEqual(rest,initial.slice(8));
    assert.equal(confirmed,i);
    const proof=Buffer.from(await crypto.subtle.digest('SHA-256',initial)).toString('hex');
    const result=await hit({...body,op:'confirm',receipt:proof});
    const raw=Buffer.from((await result.json()).material,'base64');
    const aes=await crypto.subtle.importKey('raw',raw.subarray(0,32),'AES-GCM',false,['decrypt']);
    assert.equal(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:raw.subarray(32)},aes,initial)),ids[i]);
    assert.equal(confirmed,i+1);
    reserved = true;
    const prior = reads;
    assert.equal((await hit(body)).status,409);
    assert.equal(reads,prior);
    reserved = false;
    assert.equal((await hit({ op: 'download', key: files[0].key, token })).status, 400);
    assert.equal((await hit({ ...body, key: folders.get(other)[0].name, token, id: other })).status, 404);
    assert.equal(reserved,false);
    assert.equal((await hit({ op: 'transfer', key: '../' + other + '/file', token })).status, 400);
    for (const op of ['upload', 'accounts', 'remove', 'toggle', 'reset', 'share', 'file-policy', 'account-policy', 'traffic', 'inbox-quota', 'set-inbox-quota', 'overview', 'timeline']) {
      assert.equal((await hit({ op, token, id: other })).status, 400);
    }
  }
  assert.equal((await hit({ op: 'list', token: 'x'.repeat(72) })).status, 401);
});

test('social counters accept platform actions only from the site and never forward visitor data',async()=>{
  const calls=[];
  const hit = (platform,action,origin=env.SITE_ORIGIN)=>signed(new Request(env.SITE_ORIGIN+'/api/device-session/social',{
    method:'POST',headers:{'Content-Type':'application/json',Origin:origin},
    body: JSON.stringify({platform,action})
  }),{...env,connectClient:async()=>({rpc(...args){calls.push(args);return {error:null};}})},{});
  assert.equal((await hit('github','open','https://other.example')).status,403);
  assert.equal((await hit('github','copy')).status,400);
  assert.equal((await hit('other','open')).status,400);
  assert.equal((await hit('discord','copy')).status,200);
  assert.equal((await hit('x','open')).status,200);
  assert.deepEqual(calls,[
    ['record_social_action',{p_platform:'discord',p_action:'copy'}],
    ['record_social_action',{p_platform:'x',p_action:'open'}]
  ]);
});

test('the proxy requires recent homepage visits, limits sources and signs requests for the edge', async () => {
  const origin = 'https://mqmr.bio';
  const allow = {limit: async () => ({success:true})};
  const deny = {limit: async () => ({success:false})};
  const bindings = {
    MQR_SIGNING_KEY: Buffer.from(await crypto.subtle.exportKey('pkcs8',signingKeys.privateKey)).toString('base64'),
    PAGE_VIEW:allow, SOCIAL:allow, EVENT_BUDGET:allow, GUEST_LOGIN:deny, GUEST_ACTION:allow
  };
  globalThis.fetch = async () => new Response('page');
  const page = await proxy.fetch(new Request(origin+'/'),bindings);
  const cookie = page.headers.get('set-cookie').split(';')[0];
  let writes=0;
  const config = {...env,SITE_ORIGIN:origin,connectClient:async()=>({
    rpc(){ writes++; return {error:null}; }
  })};
  const url=origin+'/api/device-session/';
  globalThis.fetch = (dest,init) => worker.fetch(new Request(url+dest.split('/').pop(),init),config,{});
  const req = (route, value, ticket='') => {
    const body=JSON.stringify(value);
    return new Request(url+route, {method:'POST',body,headers:{
      'CF-Connecting-IP':'192.0.2.1', 'Content-Type':'application/json', 'Content-Length':String(body.length),
      Origin:origin,Cookie:ticket
    }});
  };
  assert.equal((await worker.fetch(req('view',{},cookie),config,{})).status,403);
  assert.equal((await worker.fetch(req('connect',{op:'login'}),config,{})).status,403);
  assert.equal((await proxy.fetch(req('connect',{op:'login'}),bindings)).status,429);
  assert.equal((await proxy.fetch(req('view',{}),bindings)).status,403);
  assert.equal((await proxy.fetch(req('view',{},cookie),bindings)).status,200);
  bindings.EVENT_BUDGET=deny;
  assert.equal((await proxy.fetch(req('view',{},cookie),bindings)).status,429);
  assert.equal(writes,1);
});
