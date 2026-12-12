import { loadProfileRecord, platforms, profileChangeKey } from './profile-content.js?v=profile-2';
import { applyAppearance, normalizeAppearance, renderTitle, titleText } from './profile-appearance.js?v=profile-2';
import { bindProfileDetails } from './profile-details.js?v=pointer-idle-1';
import { cursorTrail } from './cursor-trail.js';

const site = document.querySelector('.profile-home');
const updateProfileDetails = bindProfileDetails(site);
updateProfileDetails('Ethan');
const title = document.querySelector('#name');
const setTrail = cursorTrail(site, document.querySelector('#cursor-trail'));
let rendered;
let revision;
let loading = false;
let retryTimer;
const loadError = document.querySelector('.profile-load-error');
const retryButton = loadError.querySelector('button');
const list = document.querySelector('.profile-list');
const originalPhotos = Object.fromEntries([...list.querySelectorAll('[data-profile]')]
  .map(anchor => [anchor.dataset.profile, anchor.querySelector('.profile-photo').getAttribute('src')]));

function showTitle(profile) {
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
    updateProfileDetails(profile.name);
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
