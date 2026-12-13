import { request, storageURL, getSession, clearSession, showFiles } from './connect.js';

if (self !== top) throw Error('Open this page directly.');
const token = getSession();
const list = document.querySelector('#downloads');
const status = document.querySelector('#download-status');
const refresh = document.querySelector('#refresh');
function leave() {
  list.replaceChildren();
  if (getSession() === token) clearSession();
  location.replace('/Stealth/');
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
    const { url } = await request({ op: 'download', key: file.key, token });
    const link = document.createElement('a');
    link.href = storageURL(url);
    link.download = file.name;
    link.rel = 'noreferrer';
    link.click();
  });
}
function load() {
  run(refresh, async () => {
    status.textContent = 'Loading files…';
    const { files } = await request({ op: 'list', token });
    showFiles(list, files, download, 'Download ↓');
    status.textContent = '';
  });
}
document.querySelector('#exit').onclick = async () => {
  list.replaceChildren();
  clearSession();
  await request({ op: 'logout', token }).catch(() => {});
  leave();
};
refresh.onclick = load;
window.addEventListener('pagehide', () => list.replaceChildren());
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
if (token) load();
else leave();
