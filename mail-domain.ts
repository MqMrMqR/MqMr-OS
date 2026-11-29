import { createClient } from 'npm:@supabase/supabase-js@2.119.2';
import { validOutgoingHtml } from './mail-format.js';
import { normalizeMailSearch } from './mail-search.js';
const url=Deno.env.get('SUPABASE_URL')!, key=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
const ownerId = '5922fd59-f07a-4ec9-8939-abc615b7c640';

// Decode only after getUser has verified this exact token with Supabase Auth.
function usedPasswordAndTotp(token: string): boolean {
 try {
  const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  const { sub, amr, aal } = JSON.parse(atob(payload));
  if (sub !== ownerId || aal !== 'aal2' || !Array.isArray(amr)) return false;
  return amr.some(entry => entry?.method === 'password') && amr.some(entry => entry?.method === 'totp');
 } catch {
  return false;
 }
}
const origins=new Set(['https://mqmr.bio','https://www.mqmr.bio','http://127.0.0.1:8765','http://localhost:8765']);
const email=/^[^\s<>@\r\n]+@[^\s<>@\r\n]+\.[^\s<>@\r\n]+$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
type MailSummary = {
 id: string; sender: string; recipients: string[]; subject: string; body_preview: string;
 unread: boolean; starred: boolean; created_at: string;
};
type Attachment = { name: string; content: string; type?: string };
function messageIds(value: unknown) {
 return typeof value === 'string' ? (value.match(/<[^<>\s@]+@[^<>\s@]+>/g) || []).filter(id => id.length <= 250).slice(-12) : [];
}
function validFile(value: unknown): value is Attachment {
 if (!value || typeof value !== 'object') return false;
 const file = value as Partial<Attachment>;
 if (typeof file.name !== 'string' || !file.name || file.name.length > 255 || /[\r\n]/.test(file.name) ||
     typeof file.content !== 'string' || (file.type !== undefined && typeof file.type !== 'string')) return false;
 const data = file.content;
 if (data.length % 4 !== 0) return false;
 const end = data.length - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
 for (let offset = 0; offset < end; offset += 32768) {
  if (/[^A-Za-z0-9+/]/.test(data.slice(offset, Math.min(offset + 32768, end)))) return false;
 }
 return true;
}
const fail=(error:any)=>{if(error)throw new Error('Mail storage request failed.');};
Deno.serve(async req=>{
 const origin=req.headers.get('origin')||'';
 const headers={'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':origins.has(origin)?origin:'https://mqmr.bio','Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info','Access-Control-Allow-Methods':'POST, OPTIONS','Vary':'Origin'};
 const result=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers});
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
 if(req.method!=='POST')return result({error:'Method not allowed'},405);
 if(origin&&!origins.has(origin))return result({error:'Origin not allowed'},403);
 const token=req.headers.get('authorization')?.replace(/^Bearer\s+/i,'');if(!token)return result({error:'Sign in required'},401);
 const {data:{user},error:authError}=await db.auth.getUser(token);
 if(authError||!user)return result({error:'Sign in required'},401);
 if(user.id!==ownerId||user.email!=='mqmrpc@gmail.com'||user.app_metadata?.role!=='admin'||!usedPasswordAndTotp(token))return result({error:'Unlock the mailbox with your password and authenticator code'},403);
 try{
  if(Number(req.headers.get('content-length')||0)>15000000)return result({error:'Message is too large'},413);
  const raw=await req.text();if(raw.length>15000000)return result({error:'Message is too large'},413);const input=JSON.parse(raw);
  if(input.action === 'draft-key') {
   const { data: secret, error } = await db.rpc('mail_draft_secret');
   if (error || typeof secret !== 'string' || secret.length < 32) {
    return result({ error: 'Draft encryption is not available.' }, 503);
   }
   const encoder = new TextEncoder();
   const material = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveBits']);
   const bytes = await crypto.subtle.deriveBits({
    name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(ownerId), info: encoder.encode('mqr-local-drafts-v1')
   }, material, 256);
   return result({ key: btoa(String.fromCharCode(...new Uint8Array(bytes))) });
  }
  if(input.action==='addresses'){const {data,error}=await db.from('mail_addresses').select('*').order('created_at');fail(error);return result({addresses:data});}
  if(input.action==='add-address'){const name=String(input.name||'').trim().toLowerCase();if(!/^[a-z0-9][a-z0-9._+-]{0,63}$/.test(name))return result({error:'Use letters, numbers, dots, dashes, plus or underscore'},400);const {error}=await db.from('mail_addresses').insert({address:name+'@mqmr.bio'});if(error?.code==='23505')return result({error:'Address already exists'},409);fail(error);return result({ok:true});}
  if(input.action==='list'){
   const cursor=input.cursor;
   if(cursor&&(!uuid.test(cursor.id)||!timestamp.test(cursor.date)||!Number.isFinite(Date.parse(cursor.date))))return result({error:'Invalid cursor'},400);
   const criteria=normalizeMailSearch(input.criteria??{terms:[input.search]});
   const {data,error}=await db.rpc('mail_search',{p_folder:input.folder||'ALL',p_filters:criteria,
    p_cursor_date:cursor?.date??null,p_cursor_id:cursor?.id??null});
   fail(error);
   const rows: MailSummary[] = data || [];
   const visible=rows.slice(0,25);const last=visible.at(-1);return result({messages:visible.map(m=>({id:m.id,from:m.sender,to:m.recipients.join(', '),subject:m.subject,snippet:m.body_preview,unread:m.unread,starred:m.starred,date:m.created_at})),next:rows.length>25?{date:last!.created_at,id:last!.id}:null});
  }
  if(['read','modify','attachment'].includes(input.action)){
   if(!uuid.test(String(input.id)))return result({error:'Invalid message'},400);
   if(input.action==='read'){
    const {data,error}=await db.rpc('mail_read',{p_message_id:input.id});
    fail(error);
    if (data?.direction === 'outbound' && !data.message_id && data.provider_id?.startsWith('resend:')) {
     const apiKey = Deno.env.get('RESEND_API_KEY');
     if (apiKey) {
      try {
       const receipt = await fetch('https://api.resend.com/emails/' + encodeURIComponent(data.provider_id.slice(7)), {
        headers: { Authorization: 'Bearer ' + apiKey }, signal: AbortSignal.timeout(2200)
       });
       if (receipt.ok) {
        const id = messageIds((await receipt.json()).message_id)[0];
        if (id) {
         data.message_id = id;
         await db.from('mail_messages').update({ message_id: id }).eq('id', input.id);
        }
       }
      } catch { /* Older records and send-only keys may have no retrievable Message-ID. */ }
     }
    }
    if (data) delete data.provider_id;
    return data ? result(data) : result({error:'Message not found'},404);
   }
   if(input.action==='modify'){const change:Record<string,boolean>={};for(const field of ['unread','starred','trash'])if(typeof input[field]==='boolean')change[field]=input[field];if(input.archive===true)change.archived=true;const {error}=await db.from('mail_messages').update(change).eq('id',input.id);fail(error);return result({ok:true});}
   if(typeof input.attachment!=='string'||input.attachment.length>80)return result({error:'Invalid attachment'},400);
   const {data,error}=await db.rpc('mail_attachment',{p_message_id:input.id,p_attachment_id:input.attachment});
   fail(error);
   return data===null ? result({error:'Attachment not found'},404) : result({data});
  }
  if(input.action==='send'){
   const apiKey=Deno.env.get('RESEND_API_KEY');if(!apiKey)return result({error:'Resend sending connection has not been configured'},503);
   if(!email.test(String(input.to))||!uuid.test(String(input.idempotencyKey))||typeof input.text!=='string'||input.text.length>1000000||typeof input.subject!=='string'||input.subject.length>998||/[\r\n]/.test(input.subject))return result({error:'Invalid message fields'},400);
   const html = input.html ?? '';
   if (typeof html !== 'string' || (html && !validOutgoingHtml(html))) return result({ error: 'Unsupported email formatting' }, 400);
   const formatted = html ? { html } : {};
   const {data:address}=await db.from('mail_addresses').select('address').eq('address',input.from).maybeSingle();if(!address)return result({error:'Create this sender address first'},400);
   const files: unknown[] = Array.isArray(input.files) ? input.files : [];
   if (files.length > 20 || !files.every(validFile) ||
       files.reduce((size, file) => size + file.content.length, 0) > 14000000) {
    return result({ error: 'Invalid or oversized attachments' }, 400);
   }
   const parent = messageIds(input.replyId)[0];
   const references = parent ? [...new Set([...messageIds(input.replyReferences), parent])].slice(-12).join(' ') : '';
   const threading = parent ? { headers: { 'In-Reply-To': parent, References: references } } : {};
   const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(JSON.stringify({ from: input.from, to: input.to, subject: input.subject, text: input.text,
     files, ...formatted, ...threading })))), byte => byte.toString(16).padStart(2, '0')).join('');
   const { data: claim, error: claimError } = await db.rpc('mail_reserve_send', {
    p_id: input.idempotencyKey, p_sender: input.from, p_recipient: input.to, p_hash: digest
   });
   fail(claimError);
   if (claim.limited) return result({ error: 'Hourly sending limit reached. Try later.' }, 429);
   if (claim.request_hash !== digest) return result({ error: 'The draft changed. Check the original send before starting a new one.' }, 409);
   if (claim.state === 'sent') return result({ ok: true, id: claim.provider_id });
   let providerId = claim.provider_id;
   if (!providerId) {
    if (Date.now() - Date.parse(claim.created_at) > 23 * 3600000) {
     return result({ error: 'This send request expired. Check Sent and the delivery logs before sending again.' }, 409);
    }
    const response = await fetch('https://api.resend.com/emails', {
     method: 'POST', headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json',
      'Idempotency-Key': 'mqmr-' + input.idempotencyKey },
     body: JSON.stringify({ from: input.from, to: [input.to], subject: input.subject, text: input.text, ...formatted, ...threading,
      attachments: files.map(file => ({ filename: file.name, content: file.content })) }),
     signal: AbortSignal.timeout(18000)
    });
    const sent = await response.json().catch(() => ({}));
    if (!response.ok) {
     if ([400, 401, 403, 422].includes(response.status)) {
      await db.from('mail_outbox').update({ state: 'failed' }).eq('id', input.idempotencyKey).is('provider_id', null).neq('state', 'sent');
     }
     return result({ error: `Resend could not confirm the send (HTTP ${response.status}). Retry this same draft.` }, 502);
    }
    if (typeof sent.id !== 'string' || !sent.id) return result({ error: 'Resend returned an incomplete receipt. Retry this same draft.' }, 502);
    providerId = sent.id;
    // Persist the receipt first so the Sent copy can be repaired even after the provider's retry window.
    await db.from('mail_outbox').update({ provider_id: providerId }).eq('id', input.idempotencyKey).neq('state', 'sent');
   }
   const { error: saveError } = await db.rpc('mail_finalize_send', {
    p_id: input.idempotencyKey, p_provider_id: providerId,
    p_message: { sender: input.from, recipient: input.to, subject: input.subject, text: input.text, html,
     mail_references: references || null,
     attachments: files.map((file, index) => ({ id: String(index), name: file.name, data: file.content, type: file.type })) }
   });
   if (saveError) return result({ error: 'Resend accepted this message. Retry this same draft to finish saving it in Sent.' }, 503);
   return result({ ok: true, id: providerId });
  }
  return result({error:'Unknown mail action'},400);
 }catch{return result({error:'Mail request failed. Please retry.'},500);}
});
