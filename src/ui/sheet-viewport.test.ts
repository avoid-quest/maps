import assert from 'node:assert/strict';
import test from 'node:test';
import { plannerLayout } from '../features/planner/planner-layout';
import { SHEET_HANDLE_HEIGHT, sheetBodyHeight } from './sheet-viewport';

test('a moving sheet ends at the inset through every intermediate position', () => {
  const window = 814.5;
  for (const inset of [0, 8, 24]) {
    for (const top of [8, 47.25, 201, 407, 565.5, 616]) {
      const body = sheetBodyHeight(window, inset, top);
      assert.equal(top + SHEET_HANDLE_HEIGHT + body, window - inset);
    }
  }
});

test('the planner reserves the footer once and the collapsed card shows only its header', () => {
  const { footer, peekHeight } = plannerLayout(411, 1, false, true);
  const scrollHeight = (height: number) => sheetBodyHeight(814, 8, 814 - 8 - height) - 56 - 1 - footer;
  assert.equal(scrollHeight(peekHeight), 0);
  assert.equal(scrollHeight(407), 218);
  assert.equal(scrollHeight(798), 609);
});

test('an Android resize or downward overdrag cannot create a negative layout', () => {
  assert.equal(sheetBodyHeight(312, 8, 407), 0);
  assert.equal(sheetBodyHeight(814, 8, 801.5), 0);
  assert.equal(sheetBodyHeight(312, 8, 12), 272);
});
