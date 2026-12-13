import { bindPointer } from './profile-details.js?v=frames';
import { cursorTrail } from './cursor-trail.js?v=frames';
import { normalizeAppearance } from './profile-appearance.js?v=studio';

const surface = document.querySelector('.workspace-surface');
// The live profile preview has its own canvas, pointer coordinates and colors.
surface.querySelector('#theme-preview')?.addEventListener('pointermove', event => {
  event.stopPropagation();
  surface.removeAttribute('data-profile-pointer');
}, { passive: true });

bindPointer(surface, { magnetic: false });
cursorTrail(surface, surface.querySelector(':scope > canvas'))(normalizeAppearance());
