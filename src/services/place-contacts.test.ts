import assert from 'node:assert/strict';
import test from 'node:test';
import { sourceLines } from '../features/places/place-detail-model';
import { normalizeExternalLink } from '../features/app/external-link';
import { osmVenues } from './osm-venues';
import { placeCatalog } from './place-catalog';
import { dialNote, dialNumber, placePhone, placeWebsite, websiteAction } from './place-contacts';
import { savedPlace } from './saved-place';

test('a website cannot become a dial action, an app install, a redirect or an invalid host', () => {
  for (const website of [
    'tel:+390111234567', 'mailto:info@example.it', 'https://user:pass@example.it', 'https://example.it:65536',
    'https://.example.it/', 'https://-example.it/', 'https://example.001/', 'https://127.0.0.1/', 'https://printer.local/',
    'https://example.it/\u202edoc', 'https://example.it/%E2%80%AE', 'https://example.it/%ZZ', 'https://example.it/"><img',
    'https://example.it/menuhttps://example.it/menu', 'https://example.it/logo.PNG?v=1', 'https://example.it/store.apk',
    'https://www.google.it/url?url=https%3A%2F%2Fexample.it', 'https://example.it/r?trg=https://other.it/',
    'https://www.google.com/search?q=esempio', 'https://example.business.site/', 'https://play.google.com/store/apps/details?id=app',
  ]) assert.equal(placeWebsite(website), undefined, website);
});

test('website cleaning keeps store parameters, valid paths, selected language and fragments', () => {
  for (const [raw, expected] of [
    ['www.example.it', 'www.example.it'],
    ['https://xn--vanit-1qa.example/caffè', 'https://xn--vanit-1qa.example/caffè'],
    ['https://example.it/torino%20(to)/?UTM_Source=feed&%66bclid=id&storeId=02&lang=it#menu', 'https://example.it/torino%20(to)/?storeId=02&lang=it#menu'],
    ['example.it/list?q=a+b&q=a%26b&y_source=ref&gclid=id', 'example.it/list?q=a+b&q=a%26b'],
    ['https://example.it/store?nannyReference=42?mtm_campaign=brand&mtm_kwd=it&source=yext', 'https://example.it/store?nannyReference=42'],
    ['https://www.instagram.com/esempio/?igshid=code#info', 'https://www.instagram.com/esempio/#info'],
    ['https://www.facebook.com/profile.php?id=42&ref=bookmarks', 'https://www.facebook.com/profile.php?id=42'],
    ['https://example.it/?ref=menu&cid=42&pk_store=7&pk_source=demo', 'https://example.it/?ref=menu&cid=42&pk_store=7'],
  ] as const) {
    assert.equal(placeWebsite(raw), expected);
    assert.equal(placeWebsite(expected), expected);
  }
});

test('links to messaging and maps apps identify their destination before the tap', () => {
  assert.equal(websiteAction('https://wa.me/390111234567'), 'WhatsApp');
  assert.equal(websiteAction('https://chat.whatsapp.com/example'), 'WhatsApp');
  assert.equal(websiteAction('https://t.me/example'), 'Telegram');
  assert.equal(websiteAction('https://www.google.it/maps/place/example'), 'Google Maps');
  assert.equal(websiteAction('https://wa.me.example/'), 'Sito web');
  assert.equal(websiteAction('https://example.it/?q=t.me/example'), 'Sito web');
});

test('distinguish national mobiles beginning 39 from a missing international plus', () => {
  for (const [phone, expected] of [
    ['393 952 4597', '3939524597'], ['390111234567', '+390111234567'], ['393331234567', '+393331234567'],
    ['+39 011 123 4567', '+390111234567'], ['+39 (011) 1234567', '+390111234567'], ['011.123.456', '011123456'],
    ['06 0708', '060708'], ['800 123 456', '800123456'], ['+39-800123456', '+39800123456'], ['+33 1 23 45 67 89', '+33123456789'],
  ] as const) assert.equal(dialNumber(phone), expected, phone);
  assert.equal(dialNote('+390111234567'), undefined);
  assert.equal(dialNote('800123456'), undefined);
  assert.match(dialNote('+33123456789')!, /internazionale/);
  assert.match(dialNote('199123456')!, /pagamento/);
  assert.match(dialNote('+39899123456')!, /pagamento/);
  for (const number of ['115215498', '+39011000000', '011 111111']) {
    assert.ok(placePhone(number), 'retain the doubtful source value for a warning');
    assert.equal(dialNumber(number), undefined);
  }
});

test('saved snapshots stay usable and keep source evidence independently of contact validation', () => {
  const place = {
    id: 'one', name: 'Caffè', coordinate: { latitude: 45.07, longitude: 7.68 }, source: 'Test',
    attributions: ['Fonte'], conflictingContacts: true, dataUpdatedAt: '2026-10-11',
  };
  const damaged = { ...place, website: 'tel:+390111234567', phone: '011 123 4567 / 011 765 4321' };
  assert.deepEqual(savedPlace(damaged), place);
  assert.equal(damaged.website, 'tel:+390111234567');
  const saved = savedPlace({ ...place, website: 'example.it/?lang=it&fbclid=abc', phone: '390111234567' });
  assert.deepEqual(saved, { ...place, website: 'example.it/?lang=it', phone: '+390111234567' });
  assert.deepEqual(savedPlace(saved), saved);
});

test('bundled contacts give the same targets after saving, including the reviewed phone correction', () => {
  const museum = osmVenues().materialize('osm:N:246516587')!;
  const branch = placeCatalog.materialize('overture:6a3d87f2-cd27-40e8-891f-d6050da6f4b0')!;
  const shop = placeCatalog.materialize('overture:045ad977-ece8-45e2-a825-534a3983b932')!;
  const counter = placeCatalog.materialize('overture:0018fe1f-c980-4436-b5fa-63e3f171c2e6')!;
  assert.equal(dialNumber(museum.phone), '+390114406903');
  assert.equal(placeWebsite(museum.website), 'https://museoegizio.it/');
  assert.equal(dialNumber(counter.phone), '+390115060094');
  assert.equal(dialNumber(branch.phone), '3939524597');
  assert.equal(placeWebsite(shop.website), 'https://www2.hm.com/it_it/service-clients/shopping-at-hm/local-store.IT0418.html');
  for (const row of [museum, branch, shop, counter]) {
    const saved = savedPlace(JSON.parse(JSON.stringify(row)))!;
    assert.equal(saved.id, row.id);
    assert.equal(saved.website, row.website === null ? null : placeWebsite(row.website));
    const number = dialNumber(saved.phone);
    assert.equal(number, dialNumber(row.phone));
    assert.equal(normalizeExternalLink(`tel:${saved.phone}`), `tel:${number}`);
    assert.deepEqual(saved.fieldCorrections, row.fieldCorrections);
    assert.deepEqual(sourceLines(saved), sourceLines(row));
  }
  assert.ok(branch.fieldCorrections?.length);
  assert.match(sourceLines(savedPlace(branch)!).join(' '), /Telefono corretto da sito ufficiale/);
});
