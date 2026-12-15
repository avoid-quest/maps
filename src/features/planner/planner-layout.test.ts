import test from 'node:test';
import assert from 'node:assert/strict';
import { sheetHeights } from '../app/sheet-model';
import { modeLayout, plannerHalfHeight, plannerLayout, plannerSectionVisible, timeFormOffset, timelineColumn } from './planner-layout';

test('the newly opened schedule stays visible above the pinned footer, without scrolling a form already in view', () => {
  // 320 x 640 dp, 2x text: only the time chip and the upper edge of the
  // segmented control fit before scrolling.
  assert.equal(timeFormOffset(252, 280, 358, 0), 182);
  assert.equal(timeFormOffset(252, 280, 358, 182), undefined);
  assert.equal(timeFormOffset(252, 280, 358, 200), undefined);
  assert.equal(timeFormOffset(252, 311, 358, 0), 244, 'do not slice through the mode labels');
  assert.equal(timeFormOffset(252, 311, 358, 224), undefined, 'respect an already visible form');
  assert.equal(timeFormOffset(252, 380, 358, 0), 244, 'do not push the chip off the top');
  assert.equal(timeFormOffset(188, 208, 650, 0), undefined);
});

test('the middle detent shows the complete next action or stops after the modes', () => {
  const walk = plannerLayout(411, 1, false, true);
  const step = 8 + 99 + 12 + 56 + 12;
  assert.equal(407 - walk.peekHeight - step, 31, 'at exactly half height the button would be cut off');
  const tall = plannerHalfHeight(walk.minimumHalf, 814, false, false);
  assert.ok(tall - walk.peekHeight - step >= 50, 'outlined 48 dp button is wholly visible');
  const compact = plannerHalfHeight(walk.minimumHalf, 632, false, false);
  assert.ok(compact - walk.peekHeight < step, 'no sliver of the next action on compact screens');
  assert.equal(plannerHalfHeight(walk.minimumHalf, 814, false, true), walk.minimumHalf);
});

test('time choices remain reachable when the map has space for a manual origin', () => {
  const layout = plannerLayout(360, 1, true, false, true);
  const half = plannerHalfHeight(layout.minimumHalf, 604, true, true);
  assert.ok(604 - half - 8 >= 180);
  assert.ok(half - layout.peekHeight >= 8 + 99 + 12 + 56 + 12 + 48);
  assert.equal(plannerHalfHeight(layout.minimumHalf, 556, true, true), layout.minimumHalf);
});

test('raising the planner makes only the unlocked or uncovered actions available', () => {
  const layout = plannerLayout(360, 2, true);
  const heights = sheetHeights({ availableHeight: 556, fontScale: 2, searchBar: false,
    peekContent: 220, minimumHalf: layout.minimumHalf, peekHeight: layout.peekHeight });
  const modes = 8 + 99 + 12;
  const time = modes + 56 + 12;
  const options = time + 48 + 12;
  for (const [body, expected] of [
    [0, [false, false, false]],
    [heights.half - heights.peek, [true, false, false]],
    [heights.half - heights.peek + 60, [true, true, false]],
    [Infinity, [true, true, true]],
  ] as const) {
    assert.deepEqual([modes, time, options].map(offset => plannerSectionVisible(body, offset)), expected);
  }
});

test('a short Android screen with enlarged text keeps endpoints, modes and a usable map above the footer', () => {
  // 944×1680 at 420 dpi, less status and three-button navigation bars.
  const availableHeight = 556;
  for (const fontScale of [1.5, 2]) for (const transit of [false, true]) {
    const layout = plannerLayout(360, fontScale, transit);
    const heights = sheetHeights({ availableHeight, fontScale, searchBar: false,
      peekContent: 220, minimumHalf: layout.minimumHalf, peekHeight: layout.peekHeight });
    const map = availableHeight - 8 - heights.half;
    assert.ok(map >= 140, `only ${map} dp for the map at ${fontScale}×`);
    assert.ok(heights.half - heights.peek >= 8 + 99 + 12 + 56);
    assert.ok(layout.footer >= 48 + 4 + 42 * fontScale);
    assert.equal(plannerLayout(360, fontScale, transit, true).minimumHalf, layout.minimumHalf,
      'swapping endpoints must not cover the lower marker');
  }
});

test('transport names share space when equal icon tabs would clip A piedi or Mezzi', () => {
  assert.equal(modeLayout(320, 1), 'icons');
  assert.equal(modeLayout(411, 1.5), 'icons');
  assert.equal(modeLayout(360, 1.5), 'labels');
  assert.equal(modeLayout(360, 2), 'labels');
  assert.equal(modeLayout(320, 2), 'small-labels');
});

test('mode switches fit above the planner footer on compact displays', () => {
  for (const [width, height] of [[360, 604], [411, 812], [320, 508]] as const) {
    for (const transit of [true, false]) {
      const layout = plannerLayout(width, 1, transit);
      const sizes = sheetHeights({ availableHeight: height, fontScale: 1, searchBar: false, peekContent: 220, minimumHalf: layout.minimumHalf });
      assert.ok(sizes.half - layout.footer >= 20 + 56 + 8 + 99 + 12 + 56);
      assert.ok(height - sizes.half >= 120, 'keep part of the map available for manual pickup');
    }
  }
  assert.equal(plannerLayout(360, 1, true).stacked, true);
  assert.equal(plannerLayout(412, 1.5, false).stacked, true);
});

test('large route times keep the full clock or move onto a separate line', () => {
  for (const width of [320, 360, 411]) for (const scale of [1, 1.3, 1.5, 2]) {
    const column = timelineColumn(width, scale);
    assert.ok(column === 0 || column >= 52 * scale);
    if (scale >= 1.5) assert.equal(plannerLayout(width, scale, true).verticalSummary, true);
  }
});

test('a compact route overview leaves only the header and the full action strip over the map', () => {
  for (const fontScale of [1, 1.3, 1.5, 2]) {
    for (const transit of [true, false]) {
      const { footer, minimumHalf, peekHeight } = plannerLayout(360, fontScale, transit);
      const heights = sheetHeights({ availableHeight: 604, fontScale, peekContent: 220, minimumHalf, peekHeight, searchBar: false });
      assert.ok(heights.peek - footer >= 76 && heights.peek - footer <= 81);
      assert.ok(heights.half > heights.peek);
    }
  }
});

test('allow time selection and leave room for an origin tap on a 360 dp phone', () => {
  const layout = plannerLayout(360, 1, true, false, true);
  const sizes = sheetHeights({ availableHeight: 604, fontScale: 1, searchBar: false, peekContent: 220, minimumHalf: layout.minimumHalf + 60 });
  assert.equal(layout.footer, 72);
  assert.ok(sizes.half - layout.footer >= 20 + 56 + 8 + 99 + 12 + 56 + 12 + 48);
  assert.ok(604 - sizes.half >= 180);
});
