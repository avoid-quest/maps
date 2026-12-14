import test from 'node:test';
import assert from 'node:assert/strict';
import { coordinateText, placeShareText } from './place-sharing';

test('sharing keeps the pin, strips line breaks and omits unrelated user and provider data', () => {
  const place = {
    name: 'Parco\n città', coordinate: { longitude: -1.30000012, latitude: 42.0023456 },
    phone: 'secret', source: 'test', distanceMeters: 135, address: 'hidden',
  };
  assert.equal(coordinateText(place), '42.002346, -1.300000');
  assert.equal(placeShareText(place),
    'Parco città\n42.002346, -1.300000\nhttps://www.openstreetmap.org/?mlat=42.002346&mlon=-1.300000#map=19/42.002346/-1.300000');
});
