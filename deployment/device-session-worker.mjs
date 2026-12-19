const siteOrigin = 'https://mqmr.bio';
const prefix = '/api/device-session/';
const backend = 'https://ebufvcuxcypoxwbvcbjg.supabase.co/functions/v1/device-sessions/';
const hosts = new Set(['mqmr.bio','www.mqmr.bio']);
const hsts = 'max-age=604800';
const pages = new Set(['/', '/index.html', '/inbox.html', '/editor.html', '/privacy.html', '/downloads.html', '/Stealth', '/Stealth/', '/Stealth/index.html']);

const encoder = new TextEncoder();
const decode = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));

async function pageProof(secret, epoch) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return encode(await crypto.subtle.sign('HMAC', key, encoder.encode('page:' + epoch)));
}

async function protect(request, env, route, headers) {
  const reject = status => Response.json({error: 'Request unavailable. Please try again later.'},
    {status, headers: {'Cache-Control': 'no-store'}});
  if (request.method !== 'POST' || request.headers.get('Origin') !== siteOrigin) return reject(403);
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip || !env.MQR_SIGNING_KEY) return reject(503);
  const limit = route === 'connect' ? 4096 : 64;
  const reader = request.body?.getReader();
  if (!reader) return reject(400);
  const buffer = new Uint8Array(limit);
  let offset = 0;
  let body;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      if (offset + value.length > limit) {
        await reader.cancel();
        return reject(413);
      }
      buffer.set(value, offset);
      offset += value.length;
    }
    body = JSON.parse(new TextDecoder().decode(buffer.subarray(0, offset)));
  } catch { return reject(400); }
  finally { reader.releaseLock(); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return reject(400);
  if (route === 'connect') {
    const limiter = body.op === 'login' ? env.GUEST_LOGIN : env.GUEST_ACTION;
    if (!(await limiter.limit({key: ip})).success) return reject(429);
  } else {
    // Ten-minute buckets shared by all page loads. No per-visitor ID.
    const cookie = request.headers.get('cookie')?.match(/(?:^|; *)__Host-mqr-page=(\d+)\.([A-Za-z0-9+/=]+)/);
    const epoch = Math.floor(Date.now() / 600000);
    if (!cookie || ![epoch, epoch - 1].includes(Number(cookie[1])) ||
        cookie[2] !== await pageProof(env.MQR_SIGNING_KEY, cookie[1])) return reject(403);
    const limiter = route === 'view' ? env.PAGE_VIEW : env.SOCIAL;
    if (!(await limiter.limit({key: ip})).success ||
        !(await env.EVENT_BUDGET.limit({key:'site'})).success) return reject(429);
  }
  const payload = JSON.stringify(body);
  const stamp = String(Date.now());
  const key = await crypto.subtle.importKey('pkcs8', decode(env.MQR_SIGNING_KEY),
    { name:'ECDSA', namedCurve:'P-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign({ name:'ECDSA', hash:'SHA-256' }, key,
    encoder.encode([route, stamp, payload].join('\n')));
  headers.set('X-Mqr-Time', stamp);
  headers.set('X-Mqr-Proof', encode(signature));
  return payload;
}

export default {
  async fetch(request, env = {}) {
    const url = new URL(request.url);
    if (url.protocol === 'http:' && hosts.has(url.hostname)) {
      // Redirect navigation only. A credential POST over HTTP must never reach an upstream.
      if (!['GET','HEAD'].includes(request.method)) return new Response('Use HTTPS.', {status:400});
      return Response.redirect(siteOrigin + url.pathname + url.search, 308);
    }
    if (!url.pathname.startsWith(prefix)) {
      const upstream = await fetch(request);
      if (url.protocol !== 'https:' || !hosts.has(url.hostname)) return upstream;
      const response = new Response(upstream.body, upstream);
      response.headers.set('Strict-Transport-Security', hsts);
      if (pages.has(url.pathname)) {
        if (!response.headers.get('Content-Security-Policy')?.includes("frame-ancestors 'none'")) {
          response.headers.append('Content-Security-Policy', "frame-ancestors 'none'");
        }
        response.headers.set('X-Frame-Options', 'DENY');
        response.headers.set('X-Content-Type-Options', 'nosniff');
        response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
      }
      if (env.MQR_SIGNING_KEY && request.method === 'GET' && response.ok &&
          (url.pathname === '/' || url.pathname === '/index.html')) {
        const epoch = Math.floor(Date.now() / 600000);
        const proof = await pageProof(env.MQR_SIGNING_KEY, epoch);
        response.headers.append('Set-Cookie', '__Host-mqr-page=' + epoch + '.' + proof +
          '; Max-Age=1200; Path=/; Secure; HttpOnly; SameSite=Strict');
        response.headers.set('Cache-Control', 'private, no-store');
      }
      return response;
    }
    const route = url.pathname.slice(prefix.length);
    if (url.origin !== siteOrigin || !/^[a-z-]+$/.test(route)) {
      return Response.json({ error: 'Not found.' }, { status: 404 });
    }
    const headers = new Headers();
    for (const name of ['authorization', 'content-type', 'origin', 'sec-fetch-site', 'user-agent']) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    const sessionCookie = request.headers.get('cookie')?.split(';').map(value => value.trim())
      .find(value => value.startsWith('__Host-mqr-device='));
    if (sessionCookie && !['social','view','connect'].includes(route)) headers.set('cookie', sessionCookie);
    try {
      let body = request.body;
      if (['social','view','connect'].includes(route)) {
        body = await protect(request, env, route, headers);
        if (body instanceof Response) return body;
      }
      const upstream = await fetch(backend + route, {
        method: request.method, headers, body,
        redirect: 'manual', cache: 'no-store', ...(request.body && { duplex: 'half' })
      });
      if (upstream.status >= 300 && upstream.status < 400) {
        return Response.json({ error: 'Unexpected session server redirect.' }, {
          status: 502, headers: { 'Cache-Control': 'no-store' }
        });
      }
      const output = new Headers({
        'Content-Type': route === 'connect' && upstream.ok && upstream.headers.get('content-type') === 'application/octet-stream'
          ? 'application/octet-stream' : 'application/json',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Strict-Transport-Security': hsts
      });
      const cookies = upstream.headers.getSetCookie?.() ?? upstream.headers.getAll('Set-Cookie');
      const cookie = cookies.find(value => value.startsWith('__Host-mqr-device='));
      if (cookie) output.set('Set-Cookie', cookie);
      return new Response(upstream.body, { status: upstream.status, headers: output });
    } catch {
      return Response.json({ error: 'Device sessions are temporarily unavailable.' }, {
        status: 503, headers: { 'Cache-Control': 'no-store' }
      });
    }
  }
};
