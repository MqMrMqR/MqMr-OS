import { bindPointer } from './profile-details.js?v=dec-2';
import { normalizeAppearance } from './profile-appearance.js?v=profile-2';
import { cursorTrail } from './cursor-trail.js';

bindPointer(document.body);
cursorTrail(document.body, document.querySelector('canvas'))(normalizeAppearance());
