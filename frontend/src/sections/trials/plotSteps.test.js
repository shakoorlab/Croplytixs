import { test } from 'node:test';
import assert from 'node:assert/strict';

import { arrowStep, isTextEntry, nearestScrollTop, scrollWithin } from './plotSteps.js';

/**
 * A stand-in for a DOM element: `selectors` lists the selector parts it
 * matches, and closest() looks at it, then its parent, as the DOM does.
 */
function element(selectors = [], { type, parent = null } = {}) {
  const node = {
    type,
    closest(selector) {
      const parts = selector.split(',').map((part) => part.trim());
      if (parts.some((part) => selectors.includes(part))) return node;
      return parent ? parent.closest(selector) : null;
    }
  };
  return node;
}
const input = (type) => element(['input'], { type });
const ROW = element(['tr']);
const down = { key: 'ArrowDown' };
const up = { key: 'ArrowUp' };
const step = (event, activeElement = ROW, hasSelection = true) => arrowStep(event, { hasSelection, activeElement });

test('↑ steps back, ↓ steps on, any other key does nothing', () => {
  assert.equal(step(up), -1);
  assert.equal(step(down), 1);
  ['ArrowLeft', 'ArrowRight', 'Enter', ' ', 'j', 'Escape'].forEach((key) => assert.equal(step({ key }), null, key));
});

test('with no plot selected the arrows are left to the browser', () => {
  assert.equal(step(down, ROW, false), null);
  assert.equal(step(up, null, false), null);
});

test('a held Ctrl, Meta, Alt or Shift leaves the key alone', () => {
  ['ctrlKey', 'metaKey', 'altKey', 'shiftKey'].forEach((modifier) => assert.equal(step({ ...down, [modifier]: true }), null, modifier));
});

test('typing in a text, number or radio input, a textarea, a select or an editable element blocks the step', () => {
  [input('text'), input('number'), input('radio'), input(undefined), element(['textarea']), element(['select'])].forEach((active) =>
    assert.equal(step(down, active), null)
  );
  assert.equal(step(down, element(['[contenteditable="true"]'])), null);
  // inside an editable element, not on it
  assert.equal(step(down, element(['span'], { parent: element(['[contenteditable="true"]']) })), null);
});

test('a checkbox (the Switch) and button inputs do not block the step', () => {
  ['checkbox', 'button', 'submit', 'reset', 'CHECKBOX'].forEach((type) => assert.equal(step(down, input(type)), 1, type));
});

test('focus in a listbox, menu or slider blocks the step', () => {
  ['[role="listbox"]', '[role="menu"]', '[role="slider"]'].forEach((role) => {
    assert.equal(step(down, element([role])), null, role);
    assert.equal(step(down, element(['li'], { parent: element([role]) })), null, `inside ${role}`);
  });
});

test('a closed Select (combobox) or a button that opens a popup blocks the step', () => {
  // MUI Select: the focused div is a combobox with aria-haspopup="listbox"
  assert.equal(step(down, element(['[role="combobox"]', '[aria-haspopup]'])), null);
  assert.equal(step(up, element(['[role="combobox"]'])), null);
  assert.equal(step(down, element(['[aria-haspopup]'])), null); // a menu button
  assert.equal(step(down, element(['svg'], { parent: element(['[aria-haspopup]']) })), null);
});

test('focus on a row, the page or nothing allows the step', () => {
  assert.equal(step(down, ROW), 1);
  assert.equal(step(down, element(['body'])), 1);
  assert.equal(step(down, null), 1);
});

test('isTextEntry on its own', () => {
  assert.equal(isTextEntry(null), false);
  assert.equal(isTextEntry({}), false); // no closest(): not an element
  assert.equal(isTextEntry(input('search')), true);
  assert.equal(isTextEntry(input('checkbox')), false);
  assert.equal(isTextEntry(element(['button'])), false);
});

// A 300 px high scroll box scrolled to 1000, with 30 px rows: the band is 1000 to 1300.
const BOX = { scrollTop: 1000, viewHeight: 300, itemHeight: 30 };

test('a row inside the visible band leaves the scroll as it is', () => {
  assert.equal(nearestScrollTop({ ...BOX, itemTop: 1100 }), 1000);
  assert.equal(nearestScrollTop({ ...BOX, itemTop: 1000 }), 1000); // at the top edge
  assert.equal(nearestScrollTop({ ...BOX, itemTop: 1270 }), 1000); // at the bottom edge
});

test('a row above the band scrolls up to it, a row below scrolls down just enough', () => {
  assert.equal(nearestScrollTop({ ...BOX, itemTop: 900 }), 900);
  assert.equal(nearestScrollTop({ ...BOX, itemTop: 1290 }), 1020); // its bottom on the band's bottom
  assert.equal(nearestScrollTop({ ...BOX, itemTop: 2000 }), 1730);
});

test('a row under the sticky header counts as hidden', () => {
  // band 1040 to 1300 with a 40 px header
  assert.equal(nearestScrollTop({ ...BOX, itemTop: 1020, stickyTop: 40 }), 980); // its top just under the header
  assert.equal(nearestScrollTop({ ...BOX, itemTop: 1040, stickyTop: 40 }), 1000); // just clear of it
});

test('a row taller than the band shows its top under the header', () => {
  assert.equal(nearestScrollTop({ ...BOX, itemTop: 1100, itemHeight: 400 }), 1100);
  assert.equal(nearestScrollTop({ ...BOX, itemTop: 1100, itemHeight: 280, stickyTop: 40 }), 1060);
});

test('the scroll never goes below 0', () => {
  assert.equal(nearestScrollTop({ scrollTop: 20, viewHeight: 300, itemTop: 10, itemHeight: 30, stickyTop: 40 }), 0);
  assert.equal(nearestScrollTop({ scrollTop: 0, viewHeight: 300, itemTop: 0, itemHeight: 30 }), 0);
});

test('scrollWithin moves only the container', () => {
  // the box is at 200 px on screen and scrolled to 1000; the row is 500 px below the box's top, so at 1500 in the content
  const container = { scrollTop: 1000, clientHeight: 300, getBoundingClientRect: () => ({ top: 200 }) };
  const item = { offsetHeight: 30, getBoundingClientRect: () => ({ top: 700 }) };
  scrollWithin(container, item, 40);
  assert.equal(container.scrollTop, 1230);
  scrollWithin(null, item); // nothing to scroll: no error
  scrollWithin(container, null);
  assert.equal(container.scrollTop, 1230);
});
