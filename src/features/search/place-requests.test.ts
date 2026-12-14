import test from 'node:test';
import assert from 'node:assert/strict';
import type { SearchResult } from '../../domain/types';
import type { PreparedPlaceSearch } from '../../services/search';
import { createPlaceRequests, type PlaceResponse } from './place-requests';

const local: SearchResult = {
  source: 'locale', places: [], warnings: [], resultLimit: 60, truncated: false,
  coverage: { bounds: [7, 45, 8, 46], centerInside: true, radiusMeters: null, extent: 'package' },
};
const found: SearchResult = {
  ...local, source: 'online',
  places: [{ name: 'Via Po 1', kind: 'address', id: 'a', coordinate: { latitude: 45, longitude: 7 }, source: 'online', attributions: [] }],
};

function lookup() {
  const starts: { signal?: AbortSignal; resolve(result: SearchResult): void; reject(error: Error): void }[] = [];
  const search: PreparedPlaceSearch = {
    local, online: signal => new Promise((resolve, reject) => starts.push({ signal, resolve, reject })),
  };
  return { search, starts };
}

test('typing, pressing Search twice, opening a place and coming Back use one lookup', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const updates: PlaceResponse[] = [];
  const requests = createPlaceRequests(response => updates.push(response));
  const first = lookup(), second = lookup();
  requests.request(first.search);
  context.mock.timers.tick(300);
  requests.request(second.search);
  requests.submit(first.search);
  assert.equal(second.starts.length, 0, 'a stale form submission cannot flush the replacement query');
  requests.submit(second.search);
  requests.submit();
  context.mock.timers.tick(500);
  assert.equal(first.starts.length, 0);
  assert.equal(second.starts.length, 1);
  assert.equal(updates.at(-1)?.result, local);
  second.starts[0]!.resolve(found);
  await Promise.resolve();
  const settled = updates.at(-1);
  assert.equal(settled?.result, found);
  assert.equal(settled?.refreshing, false);
  requests.suspend();
  requests.request(second.search);
  context.mock.timers.tick(600);
  assert.equal(updates.at(-1), settled);
  assert.equal(second.starts.length, 1);
});

test('hidden, replaced and local-only searches ignore late provider results and failures', async () => {
  const updates: PlaceResponse[] = [];
  const requests = createPlaceRequests(response => updates.push(response));
  const first = lookup(), second = lookup();
  requests.request(first.search);
  requests.submit();
  requests.request(second.search);
  requests.submit();
  assert.equal(first.starts[0]?.signal?.aborted, true);
  requests.request({ local });
  assert.equal(second.starts[0]?.signal?.aborted, true);
  const count = updates.length;
  first.starts[0]!.resolve(found);
  second.starts[0]!.reject(new Error('late'));
  await Promise.resolve();
  assert.equal(updates.length, count);
});

test('suspending unfinished work cancels it, resume retries, and a failed refresh preserves usable results', async () => {
  const updates: PlaceResponse[] = [];
  const requests = createPlaceRequests(response => updates.push(response));
  const { search, starts } = lookup();
  requests.request(search);
  requests.submit();
  requests.suspend();
  assert.equal(starts[0]!.signal!.aborted, true);
  requests.request(search);
  requests.submit();
  starts[1]!.resolve(found);
  await Promise.resolve();
  requests.request(search, true);
  assert.equal(starts.length, 3);
  assert.equal(updates.at(-1)?.result, found);
  assert.equal(updates.at(-1)?.refreshing, true);
  starts[2]!.reject(new Error('Rete non disponibile'));
  await Promise.resolve();
  assert.equal(updates.at(-1)?.result, found);
  assert.equal(updates.at(-1)?.error, 'Rete non disponibile');
  assert.equal(updates.at(-1)?.refreshing, false);
});
