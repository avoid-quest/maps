import assert from 'node:assert/strict';
import test from 'node:test';
import { roadInstruction, roadManeuver } from './road-maneuver';
import { maneuverGlyph } from '../features/navigation/maneuver-presentation';

test('route preview and guidance use the same OSRM direction, never a generic straight arrow', () => {
  const turn = roadManeuver('turn', 'right');
  assert.equal(roadInstruction(turn, ' Via Roma '), 'Svolta a destra su Via Roma');
  assert.equal(maneuverGlyph(turn).mirror, true);
  assert.equal(maneuverGlyph(roadManeuver('turn', 'left')).mirror, false);
  assert.equal(roadInstruction(roadManeuver('turn', 'uturn'), ''), 'Fai inversione di marcia');
  assert.equal(roadInstruction(roadManeuver('fork', 'slight left'), ''), 'Al bivio tieni la sinistra');
  const roundabout = roadManeuver('roundabout', 'straight', 3);
  assert.equal(maneuverGlyph(roundabout).exit, 3);
  assert.equal(roadInstruction(roundabout, ''), 'Alla rotatoria prendi l’uscita 3');
  const unknown = roadManeuver('turn', 'constructor');
  assert.equal(maneuverGlyph(unknown).name, 'unknown');
  assert.equal(roadInstruction(unknown, 'Via Po'), 'Prosegui su Via Po');
});
