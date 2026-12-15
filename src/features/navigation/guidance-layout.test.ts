import test from 'node:test';
import assert from 'node:assert/strict';
import { bannerMetrics, MAX_FONT_SCALE, roadGuidanceLayout, STRIP_ROW, STRIP_STACKED, stripLayout, transitFollowLayout } from './guidance-layout';

test('banner reserves cover the tallest text state at every font scale up to the cap', () => {
  for (const scale of [1, 1.15, 1.3, 1.5, 1.8, 2, 2.5]) {
    const effective = Math.min(scale, MAX_FONT_SCALE);
    const metrics = bannerMetrics(scale);
    assert.ok(metrics.lines >= (2 * 28) * effective, 'two street lines');
    assert.ok(metrics.lines >= (28 + 24) * effective, 'one street line plus the action');
    assert.ok(metrics.firstRow >= 42 * 1.15 * effective, 'the distance line');
    assert.ok(metrics.thenRow >= 22, 'the Poi glyph fits');
  }
  assert.deepEqual(bannerMetrics(2.5), bannerMetrics(2), 'text is capped, so are the reserves');
});

test('the strip stacks on narrow screens and with large text', () => {
  assert.equal(stripLayout(412, 1), 'row');
  assert.equal(stripLayout(400, 1), 'stacked');
  assert.equal(stripLayout(360, 1), 'stacked');
  assert.equal(stripLayout(412, 1.3), 'stacked');
  assert.equal(stripLayout(915, 1.3), 'row');
});

test('transit leaves room for the map controls and keeps confirmations reachable after rotation', () => {
  for (const [width, height] of [[320, 500], [360, 568], [412, 800], [640, 280], [915, 330]] as const) {
    for (const scale of [1, 1.3, 1.5, 2]) {
      const layout = transitFollowLayout(width, height, scale);
      assert.ok(height - layout.header - layout.bottom >= 120, 'keep camera, controls and attribution visible');
      assert.ok(width - layout.side >= 300);
      assert.ok(layout.side ? layout.bottom === 0 && layout.side >= 290 : layout.bottom >= 240);
      if (width <= 360 || scale >= 1.5) assert.equal(layout.compactActions, true);
    }
  }
});

test('road guidance keeps a visible map below the current turn and beside compact landscape controls', () => {
  for (const [width, height] of [[320, 500], [360, 568], [412, 800], [640, 280], [915, 330]] as const) {
    for (const scale of [1, 1.3, 1.5, 2]) {
      const layout = roadGuidanceLayout(width, height, scale);
      const effective = Math.min(layout.maxScale, scale);
      const rows = bannerMetrics(effective);
      const top = 20 + rows.firstRow + rows.lines + (layout.compact ? 0 : rows.thenRow);
      // The Poi tab floats over the map below the banner: count it as covered map.
      const reserve = layout.side ? 0 : (layout.stacked ? STRIP_STACKED : STRIP_ROW) * effective;
      assert.ok(height - top - reserve >= 120);
      assert.ok(width - layout.side >= 300);
      if (width <= 360 && scale > 1.3) assert.equal(layout.compactActions, true);
    }
  }
  assert.equal(roadGuidanceLayout(412, 800, 1).compact, false);
  assert.equal(roadGuidanceLayout(640, 280, 2).side, 320);
});
