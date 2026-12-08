// ==============================|| TRIALS - PLOT STEPS ||============================== //

/**
 * Which keys step through the plots, as pure logic: no React and no browser,
 * so `node --test` can run it. The flight page and its expanded view call it
 * with the real key event and `document.activeElement`.
 */

// Where the arrow keys (and letters) already do something: typing, moving in
// a list, menu or slider, or opening a popup (a closed MUI Select is a
// combobox whose ↑ ↓ open its menu). A step there would act twice.
const KEYS_TAKEN = [
  'textarea',
  'select',
  '[contenteditable="true"]',
  '[role="listbox"]',
  '[role="menu"]',
  '[role="slider"]',
  '[role="combobox"]',
  '[aria-haspopup]'
].join(', ');

// Inputs that take no typing and no arrows: a Switch is a checkbox.
const KEYLESS_INPUTS = ['checkbox', 'button', 'submit', 'reset'];

const ARROWS = { ArrowUp: -1, ArrowDown: 1 };

/** True when the focused element uses the keys itself, so a step key must leave it alone. */
export function isTextEntry(element) {
  if (!element || typeof element.closest !== 'function') return false;
  if (element.closest(KEYS_TAKEN)) return true;
  const input = element.closest('input');
  return Boolean(input) && !KEYLESS_INPUTS.includes(String(input.type || 'text').toLowerCase());
}

/**
 * The plot step for a key press: -1 for ↑, 1 for ↓, or null to leave the key
 * to the browser (no plot selected, a modifier held, or focus where the
 * arrows already do something).
 */
export function arrowStep(event, { hasSelection = false, activeElement = null } = {}) {
  if (!hasSelection) return null;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return null;
  if (isTextEntry(activeElement)) return null;
  return ARROWS[event.key] ?? null;
}

/**
 * The scrollTop that brings an item into a scroll box's visible band, moving
 * as little as possible. `itemTop` is the item's top in the box's content (0
 * is the top of the scrolled content). The band starts under a sticky header
 * of `stickyTop`, so a row under the header counts as hidden. An item taller
 * than the band shows its top under the header.
 */
export function nearestScrollTop({ scrollTop, viewHeight, itemTop, itemHeight, stickyTop = 0 }) {
  const bandTop = scrollTop + stickyTop;
  const bandBottom = scrollTop + viewHeight;
  const itemBottom = itemTop + itemHeight;
  let next = scrollTop;
  if (itemHeight > viewHeight - stickyTop || itemTop < bandTop) next = itemTop - stickyTop;
  else if (itemBottom > bandBottom) next = itemBottom - viewHeight;
  return Math.max(0, next);
}

/**
 * Scrolls `container` (the element that scrolls) so `item` is in view.
 * Unlike scrollIntoView it never moves the window or any other ancestor, so
 * a step keeps the page where the user is looking.
 */
export function scrollWithin(container, item, stickyTop = 0) {
  if (!container || !item) return;
  const itemTop = item.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
  container.scrollTop = nearestScrollTop({
    scrollTop: container.scrollTop,
    viewHeight: container.clientHeight,
    itemTop,
    itemHeight: item.offsetHeight,
    stickyTop
  });
}
