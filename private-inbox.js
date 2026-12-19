import { enter } from './page-motion.js?v=09407c74da9a';
import { isOwner, lockOwner, onLocalLock, verifiedOwnerClient } from './mail-access.js?v=09407c74da9a';
import { isLocalPreview } from './preview-mode.js?v=09407c74da9a';

const mailbox = document.querySelector('#mailbox');
const gate = document.querySelector('#mailbox-gate');
const gateStatus = document.querySelector('#gate-status');
const redirect = () => location.replace('index.html?access=1');
let locking = false;
let disposeInbox;
let closingInbox;
function hideInbox() {
  // Capture innerText while the editor still participates in layout.
  closingInbox ??= disposeInbox?.() ?? Promise.resolve(true);
  mailbox.hidden = true;
  return closingInbox;
}

window.addEventListener('pagehide', () => { mailbox.hidden = true; });
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });

function afterLock(saved) {
  if (saved) return redirect();
  gate.hidden = false;
  gateStatus.textContent = 'Locked. The latest draft could not be saved. ';
  const back = document.createElement('button');
  back.textContent = 'Back to sign in';
  back.onclick = redirect;
  gateStatus.append(back);
}
async function unlock() {
  if (window.self !== window.top) {
    gateStatus.textContent = 'Open Inbox directly to sign in.';
    return;
  }
  try {
    if (isLocalPreview && sessionStorage.getItem('mqmr-inbox-preview') !== '1') return redirect();
    const clientRequest = isLocalPreview
      ? import('./preview-inbox.js?v=09407c74da9a').then(({ previewMailbox }) => previewMailbox())
      : verifiedOwnerClient({ preloadInbox: true });
    const [client, { initializeInbox }] = await Promise.all([clientRequest, import('./inbox.js?v=09407c74da9a')]);
    if (!client) return redirect();
    if (isLocalPreview) {
      mailbox.dataset.preview = 'true';
      document.querySelector('#preview-label').hidden = false;
      document.querySelector('#connect').hidden = true;
    } else {
      onLocalLock(() => { if (!locking) hideInbox().then(afterLock); });
      client.auth.onAuthStateChange((_event, session) => {
        if (!isOwner(session?.user, session?.access_token, true)) {
          if (!locking) hideInbox().then(afterLock);
        }
      });
    }

    document.querySelector('#sign-out').addEventListener('click', async event => {
      const button = event.currentTarget;
      button.disabled = true;
      locking = true;
      const saved = hideInbox();
      gate.hidden = false;
      gateStatus.textContent = 'Inbox locked. Ending the session…';
      try {
        await saved;
        if (isLocalPreview) sessionStorage.removeItem('mqmr-inbox-preview');
        else await lockOwner(client);
        afterLock(await saved);
      } catch {
        const retry = document.createElement('button');
        retry.textContent = 'Retry ending the session';
        retry.onclick = () => { button.disabled = false; button.click(); };
        gateStatus.replaceChildren('Inbox locked on this page. The server could not confirm sign-out. ', retry);
      }
    });

    disposeInbox = initializeInbox(client);
    mailbox.hidden = false;
    enter(mailbox);
    gate.hidden = true;

    if (!isLocalPreview) {
      const google = document.createElement('script');
      google.src = 'https://accounts.google.com/gsi/client';
      google.async = true;
      document.head.append(google);
    }
  } catch {
    gateStatus.textContent = 'Could not verify inbox access. Check your connection and reload.';
  }
}

unlock();
