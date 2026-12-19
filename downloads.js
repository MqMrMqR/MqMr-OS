import { enter } from './page-motion.js?v=09407c74da9a';
import { request, getSession, clearSession, showFiles } from './connect.js?v=09407c74da9a';

if (self !== top) throw Error('Open this page directly.');
const token = getSession();
const pending = 'connect-pending-link';
const fromURL = location.hash.slice(1);
if (fromURL) history.replaceState(null, '', location.pathname);
const share = /^[a-f0-9-]{72}$/.test(fromURL) ? fromURL : sessionStorage.getItem(pending);
if (share) sessionStorage.setItem(pending, share);
const all = document.querySelector('#all-files');
all.hidden = !share;
all.onclick = () => { sessionStorage.removeItem(pending); location.reload(); };
const list = document.querySelector('#downloads');
const status = document.querySelector('#download-status');
const refresh = document.querySelector('#refresh');
function leave() {
  list.replaceChildren();
  if (getSession() === token) clearSession();
  location.replace(sessionStorage.getItem(pending) ? '/Stealth/?connect=1' : '/Stealth/');
}
async function run(button, action, keepStatus) {
  button.disabled = true;
  if (!keepStatus) status.textContent = '';
  try {
    await action();
  } catch (error) {
    if (error.status === 401) return leave();
    status.textContent = error.message;
  } finally { button.disabled = false; }
}
// Keep partial bytes in this tab only. A retry requests just the missing suffix.
let pendingFile, transferring = false;
async function receive(file, progress) {
  if (pendingFile?.key !== file.key) pendingFile = {
    key:file.key, attempt:crypto.randomUUID(), bytes:new Uint8Array(Number(file.size)+16), offset:0
  };
  const state = pendingFile;
  const {bytes,attempt,key} = state;
  const common = {token,share,attempt,key};
  const meter = () => { progress.value = 99*state.offset/bytes.length; };
  meter();
  if (state.offset < bytes.length) {
    const response = await fetch('/api/device-session/connect',{
      method:'POST', headers:{'Content-Type':'application/json'}, credentials:'omit', cache:'no-store',
      body:JSON.stringify({...common,op:'transfer',offset:state.offset}),signal:AbortSignal.timeout(240000)
    });
    if (!response.ok) throw Object.assign(Error((await response.json()).error),{status:response.status});
    const reader = response.body.getReader();
    while (state.offset < bytes.length) {
      const {done,value} = await reader.read();
      if (done) break;
      if (getSession()!==token || pendingFile!==state) { await reader.cancel(); throw Error('Session ended.'); }
      bytes.set(value,state.offset);
      state.offset+=value.length;
      meter();
    }
    if (state.offset!==bytes.length) throw Error('Incomplete transfer.');
  }
  const receipt=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
    byte=>byte.toString(16).padStart(2,'0')).join('');
  if (getSession()!==token || pendingFile!==state) throw Error('Session ended.');
  const {material}=await request({...common,op:'confirm',receipt});
  const raw=Uint8Array.from(atob(material),c=>c.charCodeAt(0));
  const aes=await crypto.subtle.importKey('raw',raw.slice(0,32),'AES-GCM',false,['decrypt']);
  const data=await crypto.subtle.decrypt({name:'AES-GCM',iv:raw.slice(32)},aes,bytes);
  progress.value=100;
  return new Blob([data],{type:'application/octet-stream'});
}
async function download(file, button) {
  if (transferring || refresh.disabled) return;
  if (pendingFile && pendingFile.key!==file.key && !confirm('Discard the paused transfer?')) return;
  transferring = true;
  refresh.disabled = true;
  const controls = [...list.querySelectorAll('button:enabled')];
  controls.forEach(b=>b.disabled=true);
  const progress = document.createElement('progress');
  progress.max=100;
  progress.setAttribute('aria-label',file.name);
  button.parentElement.querySelector('div').append(progress);
  status.textContent='Downloading '+file.name+'…';
  let completed=false;
  try {
    const blob=await receive(file,progress);
    if (getSession()!==token) return;
    pendingFile=null;
    completed=true;
    const link=document.createElement('a');
    link.href=URL.createObjectURL(blob);
    link.download=file.name;
    link.textContent='Save again';
    link.className='connect-button';
    setTimeout(()=>{URL.revokeObjectURL(link.href);link.remove();},60000);
    if (share) {
      sessionStorage.removeItem(pending);
      list.replaceChildren();
    }
    status.replaceChildren('File received. ',link);
    link.click();
  } catch(error) {
    if (error.status===401) return leave();
    if ([400,404,409].includes(error.status)) {
      pendingFile=null;
      status.textContent=error.message;
    } else {
      button.textContent='Resume ↓';
      button.setAttribute('aria-label','Resume '+file.name);
      status.textContent='Transfer interrupted. Resume in this tab within 15 minutes.';
    }
  } finally {
    transferring=false;
    controls.forEach(b=>b.disabled=false);
    progress.remove();
    refresh.disabled=false;
    if (completed && !share) load(true);
  }
}
function load(keepStatus=false) {
  run(refresh, async () => {
    if (!keepStatus) status.textContent = 'Loading files…';
    const { files,welcome } = await request({ op: share ? 'resolve' : 'list', token, share });
    if (getSession() !== token) return;
    const greeting=document.querySelector('#welcome');
    greeting.hidden=!welcome;
    greeting.textContent=welcome || '';
    if (share && !files.length) {
      list.replaceChildren();
      sessionStorage.removeItem(pending);
      status.textContent = 'This link was used, expired, or belongs to another account.';
      return;
    }
    showFiles(list, files, download, 'Download ↓');
    if (!keepStatus) status.textContent = '';
  },keepStatus);
}
document.querySelector('#exit').onclick = async () => {
  list.replaceChildren();
  pendingFile=null;
  status.replaceChildren();
  clearSession();
  sessionStorage.removeItem(pending);
  await request({ op: 'logout', token }).catch(() => {});
  leave();
};
refresh.onclick = () => load();
window.addEventListener('pagehide', () => list.replaceChildren());
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
if (token) { enter(document.querySelector('.workspace-surface')); load(); }
else leave();
