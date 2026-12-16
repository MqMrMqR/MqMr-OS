import { enter, saveMotion } from './page-motion.js?v=82963c910948';
import { isLocalPreview } from './preview-mode.js?v=82963c910948';
import { url, publishableKey } from './mail-access.js?v=82963c910948';
import { bindPointer } from './profile-details.js?v=82963c910948';
import { normalizeAppearance } from './profile-appearance.js?v=82963c910948';
import { cursorTrail } from './cursor-trail.js?v=82963c910948';

enter(document.querySelector('main'));
if (!isLocalPreview) {
  // Fetch the transition only. Stealth does not need the owner's identity or links.
  const projection = new URLSearchParams({select:'motion:payload->appearance->pageMotion'});
  fetch(url+'/rest/v1/rpc/read_public_profile?'+projection, {
    headers:{apikey:publishableKey},cache:'no-store',signal:AbortSignal.timeout(4500)
  }).then(response=>response.ok?response.json():[]).then(rows=>{
    if (rows[0]) saveMotion(rows[0].motion);
  }).catch(()=>{});
}
bindPointer(document.body);
cursorTrail(document.body, document.querySelector('canvas'))(normalizeAppearance());
