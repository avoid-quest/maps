import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRouteFraming, frameCamera, mapCameraPadding, placeResultFrame, plannerCoversPoint, RESULT_MAX_ZOOM, resultFrameBounds, routeBounds, selectionZoom, planningCamera } from './map-presentation';

test('submitted cities and addresses stay centred even when other matches are closer to the old map', () => {
  const turin = { latitude: 45.07, longitude: 7.68 };
  const milan = { latitude: 45.465, longitude: 9.19 };
  const shop = { id: 'shop', coordinate: turin, name: 'Bar Milano', source: 'Test', attributions: [] };
  for (const [kind, category, zoom] of [['area', 'city', 11.5], ['street', 'pedestrian', 15], ['address', 'house', 16], ['place', 'square', 16]] as const) {
    const { bounds, maxZoom } = placeResultFrame([{ ...shop, id: 'top', name: 'Milano', kind, category, coordinate: milan }, shop], turin);
    const view = frameCamera(bounds!, { width: 360, height: 604 }, { top: 112, bottom: 334 }, maxZoom);
    assert.ok(Math.abs(view.center[0] - milan.longitude) < 1e-6 && Math.abs(view.center[1] - milan.latitude) < 1e-6);
    assert.equal(view.zoom, zoom);
  }
  assert.ok(resultFrameBounds([milan, turin], turin)![0] > 9, 'the leading venue also takes precedence over the old bias');
});

const phone = { width: 412, height: 815 };
const half = { top: 56, right: 32, bottom: 470, left: 32 };
const peek = { ...half, bottom: 226 };
const pins: [number, number][] = [[7.6816, 45.0736], [7.66745, 45.03535]];
const line = { type: 'LineString' as const, coordinates: pins };
const plan = { routeFitKey: 'route-a', route: line, cameraPadding: half, routeEndpoints: pins };

test('only taps behind the returning planner need a camera move', () => {
  const phonePlan = mapCameraPadding({ ...phone, sheetHeight: 338, panelVisible: true, navigating: false, searchBar: false });
  assert.equal(plannerCoversPoint([202, 638], phone.height, phonePlan), true, 'low map tap');
  assert.equal(plannerCoversPoint([213, 163], phone.height, phonePlan), false, 'already visible');
  assert.equal(plannerCoversPoint([18, 163], phone.height, phonePlan), false, 'side margin on a phone');
  const wide = mapCameraPadding({ width: 900, height: 525, sheetHeight: 300, panelVisible: true, navigating: false, searchBar: false });
  assert.equal(plannerCoversPoint([110, 340], 525, wide, 292), true, 'under the side sheet');
  assert.equal(plannerCoversPoint([680, 490], 525, wide, 292), false, 'next to the side sheet');
  assert.equal(plannerCoversPoint([110, 100], 525, wide, 292), false, 'above the side sheet');
});

test('refreshes and late responses respect manual map browsing; an explicit frame still works', () => {
  const camera = createRouteFraming();
  assert.equal(camera.frame({ ...plan, route: null }, phone), null);
  camera.userMoved('route-a');
  assert.equal(camera.frame(plan, phone), null, 'late route must not undo the pan');
  assert.equal(camera.frame({ ...plan, cameraPadding: peek }, phone), null);
  const overview = { ...plan, routeFitKey: 'route-a:frame-1' };
  assert.ok(camera.frame(overview, phone));
  assert.equal(camera.frame({ ...overview, route: { ...line } }, phone), null, 'refresh updates the line without reframing');
  assert.ok(camera.frame({ ...plan, routeFitKey: 'route-b' }, phone), 'explicit alternative is framed');
  assert.equal(camera.frame({}, phone), null);
  assert.ok(camera.frame(plan, phone), 'opening a new planning flow can frame again');
});

test('a whole-route overview stays visible after moving the sheet, until a gesture or a Locate', () => {
  const camera = createRouteFraming();
  const expandedMap = { ...plan, cameraPadding: peek };
  const overview = camera.frame(expandedMap, phone)!;
  assert.equal(overview.bearing, 0, 'a previous rotation would push a long route off both sides');
  assert.equal(overview.pitch, 0);
  const smaller = camera.frame(plan, phone)!;
  assert.ok(smaller.zoom < overview.zoom, 'moving the sheet up keeps the endpoints clear');
  assert.deepEqual(smaller.center, overview.center);
  assert.equal(camera.frame(plan, phone), null, 'one fit per target viewport');
  assert.deepEqual(camera.frame(expandedMap, phone), overview);
  assert.ok(camera.frame(expandedMap, { ...phone, height: 670 })!.zoom < overview.zoom);
  camera.userMoved('route-a');
  assert.equal(camera.frame(plan, phone), null, 'never zoom out after a deliberate pan');
  camera.frame({ ...plan, routeFitKey: 'route-b' }, phone);
  assert.equal(camera.frame({ ...plan, routeFitKey: 'route-b', cameraRevision: 11, cameraPadding: peek }, phone), null,
    'a new location command also leaves overview');
});

test('if routing fails, frame only the two pins, then honor the retry and any intervening gesture', () => {
  const camera = createRouteFraming();
  const loading = { ...plan, route: null };
  const offline = { ...loading, routeUnavailable: true };
  assert.equal(camera.frame(loading, phone), null);
  assert.deepEqual(camera.frame(offline, phone), planningCamera(routeBounds(line)!, phone, half));
  assert.equal(camera.frame(offline, phone), null);
  assert.equal(camera.frame(loading, phone), null);
  const detour = { ...plan, route: { ...line, coordinates: [...pins, [7.74, 45.13]] } };
  const recovered = camera.frame(detour, phone)!;
  assert.ok(recovered.center[0] > 7.7, 'a route may go well outside its endpoints');
  assert.equal(camera.frame(plan, phone), null, 'the following refresh keeps the camera still');
  camera.frame({}, phone);
  camera.frame(offline, phone);
  camera.userMoved('route-a');
  assert.equal(camera.frame(detour, phone), null, 'retry after a pan keeps the chosen area');
  camera.frame({}, phone);
  camera.userMoved('route-a');
  assert.equal(camera.frame(offline, phone), null, 'a failure cannot steal the map either');
  assert.ok(camera.frame({ ...offline, routeFitKey: 'explicit' }, phone));
});

test('Back from a walk to a platform restores the board and then the original itinerary camera', () => {
  const camera = createRouteFraming();
  const board = { ...plan, preserveRouteView: true, cameraRevision: 1 };
  assert.ok(camera.frame(plan, phone));
  assert.equal(camera.frame(board, phone), null, 'inspect the boarding stop');
  assert.ok(camera.frame({ ...plan, routeFitKey: 'walk' }, phone));
  assert.equal(camera.frame(board, phone), null, 'restore the boarding stop at street zoom');
  assert.equal(camera.frame(plan, phone), null, 'return to the saved itinerary view');
  assert.ok(camera.frame({ ...plan, routeFitKey: 'explicit' }, phone), 'explicit overview still works');
});

test('inspecting a step and going back keeps the original route overview responsive to sheet changes', () => {
  const camera = createRouteFraming();
  assert.ok(camera.frame(plan, phone));
  assert.equal(camera.frame({ ...plan, preserveRouteView: true, cameraRevision: 1, cameraPadding: peek }, phone), null);
  camera.userMoved('route-a');
  assert.equal(camera.frame({ ...plan, cameraRevision: 2 }, phone), null, 'the restored camera owns the Back transition');
  assert.ok(camera.frame({ ...plan, cameraRevision: 2, cameraPadding: peek }, phone));
});

test('stopping guidance frames the whole planning route once, even with no change to the endpoints', () => {
  const framing = createRouteFraming();
  assert.ok(framing.frame(plan, phone));
  assert.equal(framing.frame({ route: line }, phone), null, 'guidance controls its own viewport');
  assert.ok(framing.frame(plan, phone), 'the last stop is only a part of this trip');
  assert.equal(framing.frame(plan, phone), null);
});

test('both endpoints fit above the planner on a 360 dp phone, including transit time controls', () => {
  const size = { width: 360, height: 604 };
  const bounds: [number, number, number, number] = [7.66745, 45.03535, 7.6869, 45.071];
  for (const sheetHeight of [382, 442, 464, 492]) {
    const padding = mapCameraPadding({ ...size, navigating: false, panelVisible: true, searchBar: false, sheetHeight });
    const frame = planningCamera(bounds, size, padding);
    const height = size.height - padding.bottom - padding.top;
    const centerY = padding.top + height / 2;
    const y = (latitude: number) => Math.asinh(Math.tan(latitude * Math.PI / 180));
    const halfSpan = (y(bounds[3]) - y(bounds[1])) * (512 * 2 ** frame.zoom) / (4 * Math.PI);
    assert.ok(centerY - halfSpan > 16, 'top marker clears the status bar');
    assert.ok(centerY + halfSpan <= size.height - sheetHeight - 38, 'bottom marker clears the sheet');
  }
});

test('east–west overviews keep the endpoint circles clear of Locate and the map credits', () => {
  const size = { width: 320, height: 532 };
  for (const sheetHeight of [416, 236]) {
    const padding = mapCameraPadding({ ...size, navigating: false, panelVisible: true, searchBar: false, sheetHeight });
    for (const bounds of [[7.6863, 45.069, 9.18951, 45.46427], [7.651, 45.061, 7.663, 45.061]] as const) {
      const { zoom } = planningCamera([...bounds], size, padding);
      const halfWidth = (bounds[2] - bounds[0]) * (512 * 2 ** zoom) / 720;
      const margin = size.width / 2 - halfWidth;
      assert.ok(margin >= 60 + 16, `only ${margin} dp for the controls and a selected pin`);
      if (bounds[1] === bounds[3]) assert.ok(margin <= 92, 'leave at least 136 dp for an entirely horizontal plan');
    }
  }
});

test('a short northbound transit view still fits the route at 1.3× text', () => {
  // Via Nizza → Venaria by bus and train, including the loop south of the railway station.
  const bounds: [number, number, number, number] = [7.6247, 45.0220, 7.6856, 45.1352];
  const size = { width: 320, height: 488 };
  for (const sheetHeight of [376, 387]) {
    const padding = mapCameraPadding({ ...size, navigating: false, panelVisible: true, searchBar: false, sheetHeight, originAbove: true });
    assert.ok(padding.top + 10 >= 20, 'room above the destination circle');
    assert.ok(padding.bottom + 10 >= sheetHeight + 18, 'room below the lower pin');
    // The framed trace itself stays between those margins, in whole dp.
    const { zoom } = planningCamera(bounds, size, padding);
    const y = (latitude: number) => Math.asinh(Math.tan(latitude * Math.PI / 180));
    const halfSpan = (y(bounds[3]) - y(bounds[1])) * (512 * 2 ** zoom) / (4 * Math.PI);
    const centerY = padding.top + (size.height - padding.top - padding.bottom) / 2;
    assert.ok(Math.round(centerY - halfSpan) >= 20);
    assert.ok(Math.round(centerY + halfSpan) <= size.height - sheetHeight - 18);
  }
});

test('side sheets, expanded sheets, short windows and navigation leave a usable camera viewport', () => {
  for (const [width, height, sheetHeight] of [[1280, 800, 712], [393, 852, 708], [320, 568, 424], [393, 852, 280], [740, 360, 216]]) {
    for (const navigating of [false, true]) {
      const padding = mapCameraPadding({ width: width!, height: height!, sheetHeight: sheetHeight!, panelVisible: true, navigating, fontScale: 1.5 });
      assert.ok(height! - padding.top - padding.bottom >= 120);
      assert.ok(width! - padding.left - padding.right >= 120);
      if (width! >= 850 && !navigating) assert.equal(padding.bottom, 96);
    }
  }
});

test('a submitted search frames its leading nearby results, never the whole country', async () => {
  const { resultFrameBounds } = await import('./map-presentation');
  const turin = { latitude: 45.07, longitude: 7.68 };
  const mole = { latitude: 45.069, longitude: 7.6933 };
  const castello = { latitude: 45.0712, longitude: 7.6854 };
  const rome = { latitude: 41.9, longitude: 12.5 };
  const bounds = resultFrameBounds([castello, rome, mole], turin)!;
  assert.ok(bounds[0] <= mole.longitude && bounds[2] >= mole.longitude && bounds[1] <= mole.latitude && bounds[3] >= mole.latitude, 'a result ~650 m away is inside the frame');
  assert.ok(bounds[2] < 8, 'a far online match does not widen the frame');
  const single = resultFrameBounds([mole], turin)!;
  assert.ok(single[2] - single[0] >= 0.0039 && single[3] - single[1] >= 0.0039, 'one result is framed as a street area, not a point');
  assert.deepEqual(resultFrameBounds([rome], turin)!.map(value => Math.round(value)), [12, 42, 13, 42], 'only far results: frame the first one');
  assert.equal(resultFrameBounds([], turin), null);
});

test('result frames fire once per submitted search and survive leaving and returning', async () => {
  const { createOnceFraming } = await import('./map-presentation');
  const frames = createOnceFraming();
  assert.equal(frames.claim('results:1', false), false, 'not before the search settles');
  assert.equal(frames.claim('results:1', true), true);
  assert.equal(frames.claim(undefined, false), false);
  assert.equal(frames.claim('results:1', true), false, 'returning to the same search does not reframe');
  frames.userMoved('results:2');
  assert.equal(frames.claim('results:2', true), false, 'a pan before results arrive keeps the user view');
  assert.equal(frames.claim('results:3', true), true);
});

test('results metres apart frame a readable street area, never the maximum zoom', () => {
  // Eataly and Eataly Green Pea, Via Nizza 224/230, about 30 m apart.
  const bounds = resultFrameBounds([{ latitude: 45.03535, longitude: 7.667453 }, { latitude: 45.035464, longitude: 7.6666 }], { latitude: 45.07, longitude: 7.68 })!;
  assert.ok(bounds[2] - bounds[0] >= 0.004 && bounds[3] - bounds[1] >= 0.004, 'a minimum span around near-identical results');
  const view = { width: 412, height: 915 };
  const open = frameCamera(bounds, view, { top: 120, bottom: 420, left: 0, right: 0 });
  assert.ok(open.zoom <= RESULT_MAX_ZOOM && open.zoom > 14, `zoom ${open.zoom}`);
  assert.ok(Math.abs(open.center[0] - 7.6670265) < 1e-6 && Math.abs(open.center[1] - 45.035407) < 1e-4);
  // A full sheet plus keyboard can pad more than the map's height: the fit still stays capped.
  const crushed = frameCamera(bounds, view, { top: 136, bottom: 900 });
  assert.ok(Number.isFinite(crushed.zoom) && crushed.zoom <= RESULT_MAX_ZOOM);
  assert.equal(frameCamera([7.6666, 45.0354, 7.6667, 45.0355], view).zoom, RESULT_MAX_ZOOM, 'a tiny box is capped');
  // A wide box still fits rather than being capped.
  assert.ok(frameCamera([7.6, 45.0, 7.77, 45.14], view).zoom < 12);
});

test('route bounds include separate transit traces and long road polylines without an argument limit', () => {
  assert.deepEqual(routeBounds({ type: 'MultiLineString', coordinates: [[[7, 45], [7.5, 45.2]], [], [[7.6, 45.1], [8, 44]]] }), [7, 44, 8, 45.2]);
  assert.deepEqual(routeBounds({ type: 'LineString', coordinates: Array(200000).fill([7, 45]) }), [7, 45, 7, 45]);
  assert.equal(routeBounds({ type: 'MultiLineString', coordinates: [] }), null);
});

test('a venue respects street zoom while cities, streets and districts have separate useful scales', () => {
  assert.equal(selectionZoom({ kind: 'area', category: 'city' }, 18), 11.5);
  assert.equal(selectionZoom({ kind: 'area', category: 'suburb' }, 18), 14);
  assert.equal(selectionZoom({ kind: 'street' }, 10), 15);
  assert.equal(selectionZoom({ kind: 'street' }, 17.5), 17.5);
  assert.equal(selectionZoom({ category: 'bookstore' }, 17.5), 17.5);
  assert.equal(selectionZoom({ kind: 'address' }, 11), 15.75);
});

test('short plans leave visible context and include pins away from the snapped road', () => {
  const bounds = routeBounds({ type: 'LineString', coordinates: [[7.68, 45], [7.68001, 45]] }, [[7.6801, 45.0002], [7.68, 44.9999]])!;
  assert.deepEqual(bounds, [7.68, 44.9999, 7.6801, 45.0002]);
  const frame = planningCamera(bounds, { width: 360, height: 604 }, { top: 56, bottom: 370, left: 32, right: 32 });
  assert.equal(frame.zoom, 17);
});
