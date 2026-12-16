import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

// GitHub Pages serves the tracked HTML and JS. Stamp those references before
// publishing so the same script URL is used everywhere within a release.
const root = new URL('../', import.meta.url);
const names = readdirSync(root).filter(name => /\.(html|js|css)$/.test(name)
  && name !== 'cloudflare-mail-worker.js' && !/^google[0-9a-f]+\.html$/.test(name)).concat('Stealth/index.html').sort();
const source = new Map(names.map(name => [name, readFileSync(new URL(name,root),'utf8')]));
const reference = /(["'])((?:\.\.?\/|\/)?([\w-]+\.(?:js|css)))(?:\?v=[\w.-]+)?(?=\1)/g;
function rewrite(text, version) {
  return text.replace(reference, (match,quote,path,name) =>
    source.has(name) ? quote + path + version : match);
}

const hash = createHash('sha256');
for (const [name,text] of source) {
  hash.update(name + '\0' + rewrite(text,'').replaceAll('\r\n','\n') + '\0');
}
const version = '?v=' + hash.digest('hex').slice(0,12);
let changed = false;
for (const [name,text] of source) {
  const stamped = rewrite(text,version);
  if (text !== stamped) {
    changed = true;
    if (!process.argv.includes('--check')) writeFileSync(new URL(name,root),stamped);
  }
}
if (changed && process.argv.includes('--check')) {
  console.error('Static asset revisions are stale. Run node tools/version-assets.mjs.');
  process.exitCode = 1;
}
