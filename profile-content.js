import { isLocalPreview } from './preview-mode.js?v=82963c910948';
import { url, publishableKey } from './mail-access.js?v=82963c910948';
import { normalizeAppearance } from './profile-appearance.js?v=82963c910948';

const storageKey = 'mqr-profile-preview';
export const profileChangeKey = 'mqr-profile-published';
export const platforms = {
  github: { label: 'GitHub', hostnames: ['github.com', 'www.github.com'] },
  instagram: { label: 'Instagram', hostnames: ['instagram.com', 'www.instagram.com'] },
  youtube: { label: 'YouTube', hostnames: ['youtube.com', 'www.youtube.com'] },
  x: { label: 'X', hostnames: ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'] },
  discord: { label: 'Discord', hostnames: ['discord.com', 'www.discord.com'] }
};

const defaults = {
  name: 'Ethan',
  handle: 'MqMr',
  note: 'Around the internet.',
  links: {
    github: { handle: 'GitHub', href: 'https://github.com/', hidden: true },
    instagram: { handle: 'Instagram', href: 'https://www.instagram.com/', hidden: true },
    youtube: { handle: 'YouTube', href: 'https://www.youtube.com/', hidden: true },
    x: { handle: 'X', href: 'https://x.com/', hidden: true },
    discord: { handle: 'Discord', href: 'https://discord.com/', hidden: true }
  }
};

function field(value, label, maxLength) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    throw new Error(label + ' must have between 1 and ' + maxLength + ' characters.');
  }
  return value.trim();
}

export function validateProfile(data, publicView = false) {
  const profile = {
    name: field(data?.name, 'Name', 32),
    handle: field(data?.handle, 'Display handle', 24),
    note: field(data?.note, 'Intro', 150),
    appearance: normalizeAppearance(data.appearance, data.showSemicolon),
    order: [],
    links: {}
  };
  for (const key of [...(Array.isArray(data.order) ? data.order : []), ...Object.keys(platforms)]) {
    if (Object.hasOwn(platforms, key) && !profile.order.includes(key)) profile.order.push(key);
  }
  for (const [key, platform] of Object.entries(platforms)) {
    const link = data.links?.[key];
    if (publicView && (!link || link.hidden)) {
      profile.links[key] = { hidden: true };
      continue;
    }
    let address;
    try { address = new URL(field(link?.href, platform.label + ' URL', 400)); } catch {}
    if (!address || address.protocol !== 'https:' || address.username || address.password
        || !platform.hostnames.includes(address.hostname)) {
      throw new Error('Enter a valid https URL for ' + platform.label + '.');
    }
    const photo = link.photo || '';
    if (typeof photo !== 'string' || (photo && (photo.length > 24000 ||
        !/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(photo)))) {
      throw new Error('Choose a smaller image for ' + platform.label + '.');
    }
    profile.links[key] = {
      handle: field(link.handle, platform.label + ' handle', 48),
      href: address.href,
      hidden: link.hidden === true,
      photo
    };
  }
  return profile;
}

function readLocalProfile() {
  const saved = localStorage.getItem(storageKey);
  if (!saved) return { profile: validateProfile(defaults), revision: null };
  const record = JSON.parse(saved);
  return { profile: validateProfile(record.profile || record), revision: record.revision || 1 };
}

export async function loadProfileRecord(client) {
  if (isLocalPreview) return readLocalProfile();
  let records;
  if (client?.loadProfile) records = await client.loadProfile();
  else if (client) {
    const { data, error } = await client.from('profile_homepage').select('payload,revision').eq('singleton', true);
    if (error) throw new Error('The profile settings could not be loaded.');
    records = data;
  } else {
    const response = await fetch(url + '/rest/v1/rpc/read_public_profile', {
      headers: { apikey: publishableKey },
      cache: 'no-store',
      signal: AbortSignal.timeout(5500)
    });
    if (!response.ok) throw new Error('The profile settings could not be loaded.');
    records = await response.json();
  }
  const [record] = records;
  return { profile: validateProfile(record?.payload || defaults, !client), revision: record?.revision ?? null };
}

export async function loadProfile() {
  return (await loadProfileRecord()).profile;
}

export async function saveProfile(data, client, revision) {
  const profile = validateProfile(data);
  const conflict = () => new Error('The profile changed in another tab. Your edits are still here. Review the latest version before saving again.');
  if (isLocalPreview) {
    if (readLocalProfile().revision !== revision) throw conflict();
    const next = (revision || 0) + 1;
    localStorage.setItem(storageKey, JSON.stringify({ profile, revision: next }));
    return next;
  }
  if (client.saveProfile) return client.saveProfile(profile, revision);
  const table = client.from('profile_homepage');
  const request = revision === null
    ? table.insert({ singleton: true, payload: profile })
    : table.update({ payload: profile }).eq('singleton', true).eq('revision', revision);
  const { data: saved, error } = await request.select('revision').maybeSingle();
  if (error?.code === '23505' || (!error && !saved)) throw conflict();
  if (error) throw new Error('Could not publish. Recheck your session and try again.');
  return saved.revision;
}
