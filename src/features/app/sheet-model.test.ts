import test from 'node:test';
import assert from 'node:assert/strict';
import type { Place, Stop } from '../../domain/types';
import { defaultSnap, dismissesKeyboard, nextSnapDown, nextSnapUp, peekContentHeight, sheetBackStep, sheetHeaderNavigation, sheetHeights, SHEET_TOP_RESERVE, stopBoardHeight, toggledSnap } from './sheet-model';
import { initialTaskState, taskReducer, type TaskAction, type TaskState } from './task-model';

const place: Place = { id: 'p', name: 'Mole Antonelliana', coordinate: { latitude: 45.069, longitude: 7.693 }, source: 'Test', attributions: [] };
const stop: Stop = { id: 's', code: '470', name: 'Porta Nuova', coordinate: { latitude: 45.062, longitude: 7.678 }, lines: ['4'] };
const run = (...actions: TaskAction[]): TaskState => actions.reduce(taskReducer, initialTaskState);

test('snap heights are ordered, fixed per window and leave the search bar visible', () => {
  for (const availableHeight of [480, 640, 760, 900]) for (const fontScale of [0.85, 1, 1.3, 2]) for (const peekContent of [152, 220]) {
    const { peek, half, full } = sheetHeights({ availableHeight, fontScale, peekContent });
    assert.ok(peek <= half && half <= full, `${availableHeight}/${fontScale}: ${peek} ${half} ${full}`);
    assert.ok(full <= Math.max(120, availableHeight - SHEET_TOP_RESERVE));
    assert.ok(peek >= 120);
  }
  const keyboard = sheetHeights({ availableHeight: 380, fontScale: 1, peekContent: 220 });
  assert.equal(keyboard.full, 304, 'a keyboard-shrunk window lowers the full snap rather than covering the search bar');
  assert.ok(keyboard.peek <= 220);
});

test('each task opens at a resting height that shows its primary content', () => {
  assert.equal(defaultSnap(run({ type: 'focusSearch' })), 'half', 'hiding the keyboard exposes the grid of shortcuts');
  assert.equal(peekContentHeight(run({ type: 'focusSearch' }), false, 360, 1), 152);
  assert.equal(defaultSnap(run({ type: 'editQuery' })), 'half', 'results share the screen with their pins');
  assert.equal(defaultSnap(run({ type: 'openPlace', place })), 'peek');
  assert.equal(defaultSnap(run({ type: 'openPlace', place: { ...place, category: 'subway_entrance' } })), 'half',
    'let people see nearby platform choices when the tapped symbol is an entrance');
  assert.equal(defaultSnap(run({ type: 'openTab', tab: 'transit' }, { type: 'openStop', stop })), 'half', 'departures are above the fold');
  assert.equal(defaultSnap(run({ type: 'toggleSettings' })), 'full');
});

test('a title below the place header leaves room for the actions and a separate position warning', () => {
  const opened = (name: string) => run({ type: 'openTab', tab: 'saved' }, { type: 'openPlace', place: { ...place, name } });
  const long = opened('Carrefour Express Via Bertola 15/B - TORINO (TO)');
  assert.equal(peekContentHeight(opened('Mole'), false, 400, 1), 220);
  for (const [width, fontScale] of [[400, 1], [360, 1], [320, 1.5], [320, 2]] as const) {
    const peekContent = peekContentHeight(long, false, width, fontScale);
    const heights = sheetHeights({ availableHeight: 604, fontScale, peekContent, searchBar: false });
    assert.ok(heights.peek >= 252 * Math.min(fontScale, 1.5));
    assert.ok(heights.peek < heights.half && heights.half < heights.full);
  }
});

test('a keyboard reserves the whole visible list without snapping through invisible heights', () => {
  const keyboard = { availableHeight: 342, fontScale: 1, peekContent: 220 };
  assert.equal(sheetHeights(keyboard).full, 266);
  assert.equal(sheetHeights({ ...keyboard, searchBar: false }).full, 326);
  for (const availableHeight of [140, 212, 275, 300, 342, 380, 604, 815, 910]) {
    for (const fontScale of [1, 1.3, 2]) {
      const { peek, half, full } = sheetHeights({ ...keyboard, availableHeight, fontScale });
      assert.ok(peek < half && half < full, "Enter can never target an index that did not exist before the keyboard closed");
    }
  }
});

test('a compact stop board leaves room for the first direction and its platform marker at large text sizes', () => {
  for (const availableHeight of [530, 604, 720, 853]) for (const fontScale of [1, 1.35, 1.5, 2]) {
    const { half, full, peek } = sheetHeights({ availableHeight, fontScale, peekContent: 220, searchBar: false,
      minimumHalf: stopBoardHeight(availableHeight, fontScale) });
    assert.ok(half >= Math.min(availableHeight - 124, 320 + (fontScale - 1) * 160));
    assert.ok(half <= availableHeight - 124);
    assert.ok(peek < half && half < full);
  }
});

test('the expand control steps up and returns to the resting height from full', () => {
  assert.equal(nextSnapUp('peek'), 'half');
  assert.equal(nextSnapUp('full'), 'full');
  assert.equal(nextSnapDown('peek'), 'peek');
  assert.equal(toggledSnap('peek', 'peek'), 'half');
  assert.equal(toggledSnap('half', 'peek'), 'full');
  assert.equal(toggledSnap('full', 'peek'), 'peek');
  assert.equal(toggledSnap('full', 'full'), 'half', 'a task resting at full can still be reduced');
});

test('Back lowers a raised sheet before unwinding tasks, and exits only from the bare map', () => {
  const stopBoard = run({ type: 'openTab', tab: 'transit' }, { type: 'openStop', stop });
  assert.equal(sheetBackStep(stopBoard, 'full', 'half'), 'collapse');
  assert.equal(sheetBackStep(stopBoard, 'half', 'half'), 'task');
  assert.equal(sheetBackStep(stopBoard, 'peek', 'half'), 'task', 'a lowered sheet is not raised by Back');
  assert.equal(sheetBackStep(run({ type: 'openTab', tab: 'saved' }), 'half', 'half'), 'task', 'a root task closes to the map');
  assert.equal(sheetBackStep(initialTaskState, 'peek', 'peek'), 'exit');
});

test('the header shows Back only when it leads somewhere other than the map', () => {
  assert.deepEqual(sheetHeaderNavigation(run({ type: 'openTab', tab: 'transit' })), { back: false, close: true }, 'root task: Close only');
  assert.deepEqual(sheetHeaderNavigation(run({ type: 'openTab', tab: 'transit' }, { type: 'openStop', stop })), { back: true, close: true }, 'stop above Trasporti');
  assert.deepEqual(sheetHeaderNavigation(run({ type: 'openPlace', place })), { back: false, close: true }, 'a place opened from the bare map');
  assert.deepEqual(sheetHeaderNavigation(run({ type: 'toggleSettings' })), { back: false, close: true });
  assert.deepEqual(sheetHeaderNavigation(run({ type: 'openTab', tab: 'saved' }, { type: 'toggleSettings' })), { back: true, close: true }, 'settings over Salvati returns to Salvati');
});

test('a short window with shared heights keeps logical snaps, camera padding and controls consistent', async () => {
  const { logicalSnapAt, physicalIndex, physicalSnaps } = await import('../../ui/sheet-snaps');
  const keyboard = { peek: 220, half: 220, full: 304 };
  assert.deepEqual(physicalSnaps(keyboard), [220, 304], 'the gesture library never sees duplicate detents');
  assert.equal(physicalIndex(keyboard, 'half'), 0);
  assert.equal(physicalIndex(keyboard, 'peek'), 0);
  assert.equal(physicalIndex(keyboard, 'full'), 1);
  assert.equal(logicalSnapAt(keyboard, 0, 'half'), 'half', 'reaching the shared height keeps "half", not "peek"');
  assert.equal(logicalSnapAt(keyboard, 1, 'half'), 'full');
  assert.equal(logicalSnapAt(keyboard, 0, 'full'), 'peek', 'dragging down lands on the lowest snap at that height');
  assert.equal(logicalSnapAt(sheetHeights({ availableHeight: 380, fontScale: 1, peekContent: 140 }), 1, 'peek'), 'half');
  assert.equal(toggledSnap('peek', 'peek', keyboard), 'full', 'the expand control skips a snap of the same height');
  assert.equal(toggledSnap('full', 'half', keyboard), 'half');
  const tall = { peek: 220, half: 244, full: 244 };
  assert.equal(toggledSnap('full', 'half', tall), 'peek', 'from the top, the control always moves the sheet');
  assert.equal(sheetBackStep(run({ type: 'openTab', tab: 'transit' }, { type: 'openStop', stop }), 'full', 'half', tall), 'task', 'Back does not "collapse" to an identical height');
});

test('only the explicit expand control dismisses the keyboard; library-reported heights never do', () => {
  assert.equal(dismissesKeyboard('half', 'full', true), true);
  assert.equal(dismissesKeyboard(null, 'full', true), true);
  // The keyboard opening over a results sheet makes the library report its highest snap.
  assert.equal(dismissesKeyboard('half', 'full', false), false);
  assert.equal(dismissesKeyboard('full', 'full', true), false);
  assert.equal(dismissesKeyboard('full', 'half', true), false);
});

test('full sits just under the search bar and every snap is whole dp', () => {
  // Emulator geometry: 914.29 dp window, safe-area insets leave 814.48 dp for the map and sheet.
  const heights = sheetHeights({ availableHeight: 814.476, fontScale: 1, peekContent: 220 });
  assert.equal(heights.full, 738);
  const sheetTop = 814.476 - 8 - heights.full; // the library places the sheet `bottomInset` (8) above the container bottom
  assert.ok(sheetTop >= 64 && sheetTop <= 72, `top of the full sheet at ${sheetTop} dp, under the 64 dp search bar`);
  for (const value of Object.values(heights)) assert.ok(Number.isInteger(value), `${value} is whole`);
});

test('guard: the library\'s exact top-detent comparison holds for every window size', () => {
  // Defensive (not the cause of the scroll bug): gorhom unlocks scrolling only on exact equality.
  // gorhom: highest = container - full; sheetHeight = container - highest; EXTENDED iff position === container - sheetHeight.
  for (let available = 300; available <= 1400; available += 0.37) {
    const container = Math.fround(available - 8); // layout sizes arrive as float32
    const { full } = sheetHeights({ availableHeight: available, fontScale: 1, peekContent: 220 });
    const highest = container - full;
    const sheetHeight = container - highest;
    assert.equal(container - sheetHeight, highest, `window ${available.toFixed(2)} dp keeps content scrolling unlockable`);
  }
});
