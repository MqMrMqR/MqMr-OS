import { enter } from './page-motion.js?v=82963c910948';
import { request, transfer, getSession, clearSession, showFiles } from './connect.js?v=82963c910948';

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
async function run(button, action) {
  button.disabled = true;
  status.textContent = '';
  try {
    await action();
  } catch (error) {
    if (error.status === 401) return leave();
    status.textContent = error.message;
  } finally { button.disabled = false; }
}
function download(file, button) {
  run(button, async () => {
    const progress = document.createElement('progress');
    progress.max = 100;
    progress.setAttribute('aria-label', file.name);
    button.parentElement.querySelector('div').append(progress);
    refresh.disabled = true;
    try {
      const blob = await transfer('/api/device-session/connect', { op: 'transfer', key: file.key, token, share }, progress, file.size);
      if (getSession() !== token) return;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob.slice(0, blob.size, 'application/octet-stream'));
      link.download = file.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      if (share) {
        sessionStorage.removeItem(pending);
        list.replaceChildren();
        status.textContent = 'Download started. This link has been used.';
      } else load();
    } finally { progress.remove(); refresh.disabled = false; }
  });
}
function load() {
  run(refresh, async () => {
    status.textContent = 'Loading files…';
    const { files } = await request({ op: share ? 'resolve' : 'list', token, share });
    if (getSession() !== token) return;
    if (share && !files.length) {
      list.replaceChildren();
      sessionStorage.removeItem(pending);
      status.textContent = 'This link was used, expired, or belongs to another account.';
      return;
    }
    showFiles(list, files, download, 'Download ↓');
    status.textContent = '';
  });
}
document.querySelector('#exit').onclick = async () => {
  list.replaceChildren();
  clearSession();
  sessionStorage.removeItem(pending);
  await request({ op: 'logout', token }).catch(() => {});
  leave();
};
refresh.onclick = load;
window.addEventListener('pagehide', () => list.replaceChildren());
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
if (token) { enter(document.querySelector('.workspace-surface')); load(); }
else leave();
