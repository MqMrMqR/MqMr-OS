import { enter, saveMotion } from './page-motion.js';
import { loadProfileRecord, platforms, profileChangeKey } from './profile-content.js?v=flow';
import { applyAppearance, normalizeAppearance, renderTitle, titleText } from './profile-appearance.js?v=flow';
import { bindProfileDetails } from './profile-details.js?v=flow';
import { cursorTrail } from './cursor-trail.js';

const site = document.querySelector('.profile-home');
function track(platform,action) {
  if (location.hostname !== 'mqmr.bio') return;
  fetch('/api/device-session/social', {method:'POST', credentials:'same-origin', referrerPolicy:'same-origin',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({platform,action}),keepalive:true}).catch(()=>{});
}
const updateProfileDetails = bindProfileDetails(site,{onCopy:()=>track('discord','copy')});
enter(site);
window.addEventListener('pageshow',event=>{ if (event.persisted) enter(site); });
updateProfileDetails('Ethan');
const title = document.querySelector('#name');
const setTrail = cursorTrail(site, document.querySelector('#cursor-trail'));
let rendered, currentProfile, erasing = false;
const motion = matchMedia('(prefers-reduced-motion: no-preference)');
function replay() {
  if (!motion.matches || erasing || !currentProfile || title.querySelector('.title-pending') || !getSelection().isCollapsed) return;
  const initial = currentProfile;
  const letters = [...title.querySelectorAll('.title-character')];
  erasing = true;
  const erase = () => {
    if (initial !== currentProfile || !letters.length || !motion.matches) {
      erasing = false;
      renderTitle(title, currentProfile, motion.matches);
      return;
    }
    const char = letters.pop();
    char.classList.remove('title-active', 'title-caret-finish');
    char.classList.add('title-pending');
    letters.at(-1)?.classList.add('title-active');
    setTimeout(erase, Math.min(38, 560 / (letters.length || 1)));
  };
  erase();
}
title.addEventListener('click', replay);
title.addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); replay(); }
});
function replayAccess() {
  title.tabIndex = motion.matches ? 0 : -1;
  title.title = motion.matches ? 'Replay typing' : '';
}
motion.addEventListener('change', replayAccess);
replayAccess();
let revision;
let loading = false;
let retryTimer;
const loadError = document.querySelector('.profile-load-error');
const retryButton = loadError.querySelector('button');
const list = document.querySelector('.profile-list');
function countLink(event) {
  const link = event.target.closest('a[data-profile][href]');
  if (!link || event.defaultPrevented || link.closest('[hidden]')) return;
  if (event.type==='click' ? event.button===0 : event.button===1) track(link.dataset.profile,'open');
}
list.addEventListener('click',countLink);
list.addEventListener('auxclick',countLink);
const originalPhotos = Object.fromEntries([...list.querySelectorAll('[data-profile]')]
  .map(anchor => [anchor.dataset.profile, anchor.querySelector('.profile-photo').getAttribute('src')]));

function showTitle(profile) {
  currentProfile = profile;
  const text = titleText(profile);
  const { ending: { delay } } = profile.appearance;
  if (rendered?.text === text && rendered.delay === delay) return;
  renderTitle(title, profile, true);
  document.title = text;
  rendered = { text, delay };
}

const fallback = setTimeout(() => {
  const appearance = normalizeAppearance();
  setTrail(appearance);
  showTitle({ name: 'Ethan', handle: 'MqMr', appearance });
}, 390);

async function refreshProfile(retry = true) {
  if (loading) return;
  clearTimeout(retryTimer);
  loading = true;
  retryButton.disabled = true;
  try {
    const record = await loadProfileRecord();
    loadError.hidden = true;
    if (revision === record.revision) return;
    const { profile } = record;
    clearTimeout(fallback);
    applyAppearance(document.body, profile.appearance);
    document.querySelector('meta[name="theme-color"]').content = profile.appearance.colors['page-background'];
    setTrail(profile.appearance);
    showTitle(profile);
    document.querySelector('#profile-note').textContent = profile.note;
    profile.order.forEach((key, index) => {
      const link = profile.links[key];
      const anchor = list.querySelector('[data-profile="' + key + '"]');
      const row = anchor.parentElement;
      if (list.children[index] !== row) list.insertBefore(row, list.children[index]);
      row.hidden = link.hidden;
      if (link.hidden) {
        anchor.removeAttribute('href');
        anchor.querySelector('strong').textContent = '';
        anchor.querySelector('.profile-photo').removeAttribute('src');
        return;
      }
      anchor.href = link.href;
      const handle = anchor.querySelector('strong');
      handle.textContent = link.handle;
      handle.hidden = link.handle.toLowerCase() === platforms[key].label.toLowerCase();
      anchor.querySelector('.profile-photo').src = link.photo || originalPhotos[key];
    });
    document.querySelector('.profiles').hidden = profile.order.every(key => profile.links[key].hidden);
    saveMotion(profile.appearance.pageMotion);
    updateProfileDetails(profile.name,profile.appearance.footer);
    revision = record.revision;
  } catch {
    if (revision === undefined) {
      if (retry) retryTimer = setTimeout(() => refreshProfile(false), 600);
      else loadError.hidden = false;
    }
  } finally {
    loading = false;
    retryButton.disabled = false;
  }
}

retryButton.addEventListener('click', () => refreshProfile());
window.addEventListener('online', () => refreshProfile());
window.addEventListener('storage', event => { if (event.key === profileChangeKey) refreshProfile(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshProfile(); });
window.addEventListener('pageshow', event => { if (event.persisted) refreshProfile(); });
refreshProfile();
setInterval(() => { if (!document.hidden) refreshProfile(); }, 30000);

if (location.hostname === 'mqmr.bio' && !/^\?(access|connect)=1/.test(location.search)) {
  const count = () => {
    if (document.visibilityState !== 'visible') return;
    document.removeEventListener('visibilitychange', count);
    fetch('/api/device-session/view', { method: 'POST', credentials: 'same-origin', referrerPolicy: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: '{}', keepalive: true }).catch(() => {});
  };
  document.addEventListener('visibilitychange', count);
  count();
}
