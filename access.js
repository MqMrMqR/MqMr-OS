import { enter } from './page-motion.js?v=09407c74da9a';
import { isLocalPreview } from './preview-mode.js?v=09407c74da9a';
import { deviceSessionsAvailable, hasRememberedHint, rememberDevice, rememberedOwnerClient } from './device-client.js?v=09407c74da9a';
import { allowTabSession, hasTabSession, isOwner, mailboxClient, ownerEmail, sessionStorageKey } from './mail-access.js?v=09407c74da9a';
import { signInGuest } from './connect.js?v=09407c74da9a';

if (window.self !== window.top) throw new Error('Open MqR directly to sign in.');

const $ = selector => document.querySelector(selector);
const dialog = $('#access');
const form = $('#access-form');
const verification = $('#verify-form');
const email = $('#email');
const password = $('#password');
const code = $('#verification-code');
const status = $('#access-status');
const hint = $('#access-hint');
const qr = $('#authenticator-qr');
let editor = false;
let busy = false;
let client = null;
let factorId;
let pendingFactor;
let challengeRequest;
let accessOpening = 0;
let canRemember = false;

function updateRemember() {
  const guest = editor && email.value.trim().toLowerCase() !== ownerEmail;
  $('#remember-field').hidden = guest || !canRemember;
  if (guest) $('#remember-device').checked = false;
}
email.addEventListener('input', updateRemember);

function openAccess(forEditor) {
  if (dialog.open || busy) return;
  password.autocomplete = isLocalPreview ? 'off' : 'current-password';
  editor = forEditor;
  $('#access-title').textContent = editor ? 'Guest downloads' : 'Private inbox';
  $('#password-label').textContent = 'Password';
  $('#unlock').textContent = editor ? 'Connect' : 'Continue';
  $('#email-field').hidden = isLocalPreview && editor;
  email.required = !$('#email-field').hidden;
  email.value = isLocalPreview && !editor ? 'viewer@example.test' : '';
  hint.hidden = !isLocalPreview || editor;
  hint.textContent = hint.hidden ? '' : 'Use a sample password to open the inbox preview.';
  if (!isLocalPreview) {
    updateRemember();
    if (!editor) mailboxClient().catch(() => {});
    deviceSessionsAvailable().then(available => { canRemember = available; updateRemember(); });
  }
  dialog.showModal();
  enter(dialog,undefined,true);
  (email.required && !email.value ? email : password).focus();
}

function setBusy(active) {
  busy = active;
  for (const id of ['#close-access', '#unlock', '#verify', '#enroll']) $(id).disabled = active;
}

function destination() {
  return editor ? 'editor.html' : 'inbox.html';
}

function enterPreview() {
  sessionStorage.setItem(editor ? 'mqmr-editor-preview' : 'mqmr-inbox-preview', '1');
  location.assign(destination());
}

function showVerification() {
  form.hidden = true;
  verification.hidden = false;
  code.maxLength = isLocalPreview ? 2 : 6;
  code.pattern = isLocalPreview ? '[0-9]{2}' : '[0-9]{6}';
  code.setAttribute('aria-describedby', 'access-hint');
  hint.textContent = isLocalPreview ? 'Enter the preview code 69.' : 'Enter the six-digit code from your authenticator.';
  hint.hidden = false;
  code.focus();
  if (!isLocalPreview) primeChallenge();
}

function primeChallenge() {
  challengeRequest = client.auth.mfa.challenge({ factorId }).catch(() => null);
}

async function cancelPendingLogin() {
  if (pendingFactor) await client.auth.mfa.unenroll({ factorId: pendingFactor }).catch(() => {});
  if (client) await client.auth.signOut({ scope: 'local' }).catch(() => {});
}

async function openPrivate(forEditor) {
  if (dialog.open || busy) return;
  const next = forEditor ? 'editor.html' : 'inbox.html';
  if (!isLocalPreview && (hasRememberedHint() || hasTabSession())) {
    location.assign(next);
    return;
  }
  openAccess(forEditor);
  if (isLocalPreview) return;
  const opening = ++accessOpening;
  // An older remembered cookie can be discovered without delaying the form.
  const remembered = await rememberedOwnerClient().catch(() => null);
  if (remembered && opening === accessOpening && dialog.open && !busy && !email.value && !password.value) {
    location.assign(next);
  }
}

$('#open-access').addEventListener('click', () => openPrivate(false));
$('#open-connect').addEventListener('click', () => openPrivate(true));
$('#close-access').addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
dialog.addEventListener('close', async () => {
  accessOpening++;
  const signinInProgress = Boolean(client);
  if (signinInProgress) setBusy(true);
  form.reset();
  verification.reset();
  verification.hidden = true;
  form.hidden = false;
  $('#enroll').hidden = true;
  $('#authenticator-setup').hidden = true;
  qr.removeAttribute('src');
  $('#authenticator-key').textContent = '';
  status.textContent = '';
  if (/^\?(access|connect)=1$/.test(location.search)) history.replaceState(null, '', location.pathname);
  try {
    await cancelPendingLogin();
  } finally {
    client = null;
    pendingFactor = factorId = challengeRequest = undefined;
    setBusy(false);
  }
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  status.textContent = '';
  if (isLocalPreview) {
    if (!password.value.trim()) {
      status.textContent = 'Enter a sample password.';
      return;
    }
    password.value = '';
    if (editor) enterPreview();
    else showVerification();
    return;
  }

  setBusy(true);
  try {
    if (editor && email.value.trim().toLowerCase() !== ownerEmail) {
      try {
        await signInGuest(email.value, password.value);
        location.replace('/downloads.html');
      } catch (error) {
        status.textContent = error.message;
      }
      return;
    }
    const mailbox = await mailboxClient();
    const { data, error } = await mailbox.auth.signInWithPassword({
      email: email.value.trim(),
      password: password.value
    });
    if (error || !isOwner(data.user, data.session?.access_token)) {
      if (!error) await mailbox.auth.signOut({ scope: 'local' });
      status.textContent = error?.status === 429 ? 'Too many attempts. Try again later.' : 'Could not sign in. Check your email and password.';
      return;
    }
    client = mailbox;
    factorId = data.user.factors?.find(factor => factor.factor_type === 'totp' && factor.status === 'verified')?.id;
    if (!factorId) {
      const listed = await client.auth.mfa.listFactors();
      if (listed.error) throw listed.error;
      factorId = listed.data.totp[0]?.id;
    }
    if (factorId) showVerification();
    else {
      form.hidden = true;
      hint.hidden = false;
      hint.textContent = 'Set up an authenticator to finish signing in.';
      $('#enroll').hidden = false;
      $('#enroll').focus();
    }
  } catch {
    status.textContent = 'Could not start verification. Try again.';
  } finally {
    password.value = '';
    setBusy(false);
  }
});

$('#enroll').addEventListener('click', async () => {
  if (!client || busy) return;
  setBusy(true);
  status.textContent = '';
  try {
    const { data, error } = await client.auth.mfa.enroll({ factorType: 'totp', issuer: 'MqR' });
    if (error) throw error;
    pendingFactor = factorId = data.id;
    const image = data.totp.qr_code;
    if (image.startsWith('data:image/svg+xml')) qr.src = image;
    else if (image.trimStart().startsWith('<svg')) qr.src = 'data:image/svg+xml,' + encodeURIComponent(image);
    $('#authenticator-key').textContent = data.totp.secret;
    $('#authenticator-setup').hidden = false;
    $('#enroll').hidden = true;
    showVerification();
  } catch {
    status.textContent = 'Could not set up your authenticator. Try again.';
  } finally {
    setBusy(false);
  }
});

verification.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  status.textContent = '';
  if (isLocalPreview) {
    if (code.value === '69') enterPreview();
    else status.textContent = 'That code does not match.';
    code.value = '';
    return;
  }

  if (!client || !factorId) return;
  setBusy(true);
  try {
    const pressedCode = code.value;
    const primed = await challengeRequest;
    challengeRequest = undefined;
    const fresh = primed?.data && primed.data.expires_at * 1000 > Date.now() + 2500;
    const { data, error } = fresh
      ? await client.auth.mfa.verify({ factorId, challengeId: primed.data.id, code: pressedCode })
      : await client.auth.mfa.challengeAndVerify({ factorId, code: pressedCode });
    if (error || !data?.access_token) {
      status.textContent = 'That code could not be verified. Try the current code from your authenticator.';
      primeChallenge();
      return;
    }
    pendingFactor = undefined;
    const user = data.user || (await client.auth.getUser(data.access_token)).data.user;
    if (!isOwner(user, data.access_token, true)) {
      status.textContent = 'Could not verify the owner session.';
      return;
    }
    if ($('#remember-device').checked) {
      const remembered = await rememberDevice(data).catch(() => false);
      if (!remembered) {
        sessionStorage.setItem('mqr-remember-failed', '1');
      } else {
        await client.auth.stopAutoRefresh();
        sessionStorage.removeItem(sessionStorageKey);
      }
    }
    allowTabSession();
    client = null;
    location.assign(destination());
  } catch {
    status.textContent = 'Verification is temporarily unavailable. Try again.';
  } finally {
    code.value = '';
    setBusy(false);
  }
});

const params = new URLSearchParams(location.search);
if (params.get('access') === '1' || params.get('connect') === '1') openAccess(params.get('connect') === '1');
