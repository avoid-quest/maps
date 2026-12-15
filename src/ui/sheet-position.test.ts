import test from 'node:test';
import assert from 'node:assert/strict';
import { createScrollRestore, recordSectionOffset, requestMeasuredOffset, settleSection, showSummary, type SheetPosition } from './sheet-position';

test('a time editor opens just above the footer without changing the route alternatives target', () => {
  for (const initiallyExpanded of [false, true]) {
    const position: SheetPosition = { current: 0, section: 315 };
    const frames: (() => void)[] = [];
    const moved: number[] = [];
    const schedule = (frame: () => void) => frames.push(frame);
    const scroll = createScrollRestore(position, 'planner', target => moved.push(target), schedule);
    scroll.attach();
    scroll.setUnlocked(initiallyExpanded);
    const measure = requestMeasuredOffset(position, schedule);
    // The results section moves as the editor grows. Its layout callback
    // must not redirect this request to a later part of the sheet.
    position.section = 502;
    settleSection(position, schedule);
    assert.equal(frames.length, 0);
    measure(154);
    if (!initiallyExpanded) {
      assert.equal(frames.length, 0);
      scroll.setUnlocked(true);
    }
    for (const frame of frames.splice(0)) frame();
    assert.deepEqual(moved, [154]);
    position.reveal = true;
    settleSection(position, schedule);
    for (const frame of frames.splice(0)) frame();
    assert.deepEqual(moved, [154, 502]);
  }
});

test('a measured reveal yields to a drag, Back, unmount or a newer request before and after layout', () => {
  for (const when of ['before', 'after']) for (const action of ['drag', 'collapse', 'detach', 'new', 'fits']) {
    const position: SheetPosition = { current: 0, section: 355 };
    const frames: (() => void)[] = [];
    const moved: number[] = [];
    const schedule = (frame: () => void) => frames.push(frame);
    const scroll = createScrollRestore(position, 'planner', target => moved.push(target), schedule);
    const detach = scroll.attach();
    scroll.setUnlocked(true);
    const measure = requestMeasuredOffset(position, schedule);
    if (when === 'after') measure(action === 'fits' ? undefined : 241);
    if (action === 'drag') scroll.drag();
    if (action === 'collapse') showSummary(position);
    if (action === 'detach') detach();
    if (action === 'new') requestMeasuredOffset(position, schedule)(175);
    if (when === 'before') measure(action === 'fits' ? undefined : 241);
    for (const frame of frames.splice(0)) frame();
    assert.deepEqual(moved, action === 'collapse' ? [0] : action === 'new' ? [175] : []);
  }
});

function harness() {
  const frames: (() => void)[] = [];
  const moved: number[] = [];
  const position: SheetPosition = { current: 0 };
  const move = (offset: number) => moved.push(offset);
  const update = (next: Partial<SheetPosition>) => {
    Object.assign(position, next);
    settleSection(position, frame => frames.push(frame));
  };
  return { move, moved, update, draw: () => { for (const frame of frames.splice(0)) frame(); } };
}

test('one tap reveals alternatives after the sheet, scroller and measurements are ready in any order', () => {
  for (const order of ['lems', 'mlse', 'slme', 'esml']) {
    const h = harness();
    for (const step of order) {
      h.update(step === 'l' ? { section: 241 } : step === 'e' ? { expanded: true }
        : step === 's' ? { move: h.move } : { reveal: true });
      assert.deepEqual(h.moved, []);
      if (step !== order.at(-1)) h.draw();
    }
    h.update({ section: 253 });
    h.draw();
    assert.deepEqual(h.moved, [253]);
    h.update({ expanded: true });
    h.draw();
    assert.deepEqual(h.moved, [253], 'layout and timetable changes are not requests');
  }
});

test('a gesture or a page switch cancels a jump even in the final frame', () => {
  for (const cancel of [{ reveal: false }, { expanded: false }, { move: () => {} }]) {
    const h = harness();
    h.update({ reveal: true, move: h.move, expanded: true, section: 0 });
    h.update(cancel);
    h.draw();
    assert.deepEqual(h.moved, []);
  }
});

test('a provider-only map tap reveals the intended boarding after all offsets and the sheet settle', () => {
  const h = harness();
  const offsets = new Map([['timeline', 320], ['boarding:1', 18]]);
  h.update({ move: h.move, section: 241, offsets, reveal: { path: ['timeline', 'boarding:3'] }, expanded: true });
  h.draw();
  assert.deepEqual(h.moved, [], 'never use a different boarding while the requested row is being laid out');
  offsets.set('boarding:3', 452);
  h.update({ offsets });
  // The expanded form and alternatives grow in a narrower layout.
  h.update({ section: 263 });
  offsets.set('timeline', 364);
  h.draw();
  assert.deepEqual(h.moved, [1079]);
  h.update({ section: 272 });
  h.draw();
  assert.deepEqual(h.moved, [1079], 'later timetable changes leave the user in control');
  h.update({ reveal: { path: ['timeline', 'boarding:1'] } });
  h.draw();
  assert.deepEqual(h.moved, [1079, 654], 'a second tap can reveal a different boarding');
});

test('Back, a drag or opening a new task cancels a boarding reveal', () => {
  for (const action of ['back', 'drag', 'detach']) {
    const position: SheetPosition = { current: 0, section: 304 };
    const moved: number[] = [];
    const frames: (() => void)[] = [];
    const scroll = createScrollRestore(position, 'planner', target => moved.push(target), frame => frames.push(frame));
    const detach = scroll.attach();
    recordSectionOffset(position, 'timeline', 121);
    recordSectionOffset(position, 'boarding:3', 131);
    position.reveal = { path: ['timeline', 'boarding:3'] };
    scroll.setUnlocked(true);
    if (action === 'back') showSummary(position);
    if (action === 'drag') scroll.drag();
    if (action === 'detach') detach();
    for (const frame of frames) frame();
    assert.deepEqual(moved, action === 'back' ? [0] : []);
    detach();
    assert.equal(position.offsets, undefined);
  }
});

test('collapsing a detail restores primary actions even with a pending hours reveal', () => {
  const frames: (() => void)[] = [];
  const moved: number[] = [];
  const position: SheetPosition = { current: 320, key: 'detail', section: 190 };
  const scroll = createScrollRestore(position, 'detail', y => moved.push(y), f => frames.push(f));
  scroll.attach();
  scroll.layout();
  scroll.setUnlocked(true);
  position.reveal = true;
  settleSection(position, f => frames.push(f));
  showSummary(position);
  for (const f of frames) f();
  assert.deepEqual(moved, [0]);
  assert.equal(position.current, 0);
});

function returningList() {
  const frames: (() => void)[] = [];
  const moved: number[] = [];
  const memory = { key: 'itinerary', current: 533 };
  const list = createScrollRestore(memory, 'itinerary', y => moved.push(y), frame => frames.push(frame));
  const detach = list.attach();
  const draw = () => { for (const frame of frames.splice(0)) frame(); };
  return { memory, list, draw, moved, detach };
}

test('return from a stop ignores the offset and zero reported by a still locked sheet', () => {
  const { memory, list, draw, moved } = returningList();
  list.layout();
  draw();
  list.record(533);
  list.setUnlocked(true);
  list.record(0);
  assert.deepEqual(moved, []);
  assert.equal(memory.current, 533);
  draw();
  assert.deepEqual(moved, [533]);
  list.record(533);
  list.record(580);
  list.layout();
  draw();
  assert.deepEqual(moved, [533]);
  assert.equal(memory.current, 580);
});

test('a later batch can restore a deep offset, but a drag or removal owns the next frame', () => {
  for (const cancel of ['drag', 'remove']) {
    const { memory, list, draw, moved, detach } = returningList();
    list.setUnlocked(true);
    list.layout();
    list.layout();
    draw();
    list.record(300);
    assert.equal(memory.current, 533);
    list.layout();
    draw();
    assert.deepEqual(moved, [533, 533]);
    list.layout();
    if (cancel === 'drag') list.drag();
    else detach();
    list.record(150);
    draw();
    assert.deepEqual(moved, [533, 533]);
    assert.equal(memory.current, cancel === 'drag' ? 150 : 533);
  }
});
