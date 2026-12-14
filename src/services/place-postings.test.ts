import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { buildIndex, matchingEntries } from './place-index';
import { readBundledPlaces } from './place-catalog';
import { osmVenues } from './osm-venues';
import { planQuery } from './search-language';
import { searchLocalPlaces } from './search';
import type { PlacePostings } from './place-postings';

test('both published place indexes regenerate independently and byte for byte from the pinned source packages', () => {
  const result = spawnSync(process.execPath, ['../../scripts/build-place-index.ts', '--check'], {
    cwd: __dirname, encoding: 'utf8',
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});

test('place indexes reject a different source package, missing identities and missing alias references', () => {
  const businesses = readBundledPlaces();
  const data = require('../data/places.index.json') as PlacePostings;
  assert.throws(() => buildIndex(osmVenues(), data));
  assert.throws(() => buildIndex(businesses, { ...data, inputSha256: 'unrelated package' }));
  assert.throws(() => buildIndex(businesses, { ...data, byIdentity: data.byIdentity.slice(1) }));
  assert.throws(() => buildIndex(businesses, { ...data, variants: [0] }));
});

test('partial and broad names retain the same first choices as uncapped matching', () => {
  const center = { latitude: 45.0703, longitude: 7.6869 };
  const index = buildIndex(readBundledPlaces(), require('../data/places.index.json'));
  for (const query of ['negozi', 'bar', 'ri', 'ristoranti', 'Via Roma', 'Torino', 'Torino P']) {
    const plan = planQuery(query);
    const top = (limit: number) => matchingEntries([index], plan, center, limit)
      .sort((a, b) => b.rank - a.rank || b.score - a.score || a.distance - b.distance || a.place.id.localeCompare(b.place.id))
      .slice(0, 7).map(hit => hit.place.id);
    assert.deepEqual(top(7), top(Infinity), query);
  }
});

test('initials are a phrase, and station prefixes lead incidental shops in the same station', () => {
  const search = (query: string) => searchLocalPlaces(query, { latitude: 45.0703, longitude: 7.6869 });
  assert.deepEqual(search('M·A·C').map(item => item.name), ['MAC Cosmetics']);
  const offices = search('C.U.P.');
  assert.ok(offices.length && offices.every(item => /^centro unificato prenotazioni$/i.test(item.name)));
  assert.equal(search('CUP')[0]?.id, offices[0]?.id);
  assert.equal(search('COES')[0]?.id, search('C.O.E.S.')[0]?.id);
  for (const term of ['Torino P.N.', 'Torino PN', 'Porta N']) assert.equal(search(term)[0]?.id, 'rail:torino-porta-nuova');
  for (const term of ['Torino PS', 'Torino P.S.', 'Porta S']) assert.equal(search(term)[0]?.id, 'rail:torino-porta-susa');
  assert.deepEqual(search('Torino Porta').slice(0, 2).map(item => item.name), ['Torino Porta Nuova', 'Torino Porta Susa']);
});
