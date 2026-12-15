import test from 'node:test';
import assert from 'node:assert/strict';
import type { Place, Stop } from '../../domain/types';
import type { HistoryInput } from '../../services/search-history';
import { initialTaskState, taskReducer, type TaskAction, type TaskState } from '../app/task-model';
import { recordVisit } from './useHistoryRecorder';

const viewport = { latitude: 45.07, longitude: 7.68 };
const cafe: Place = { id: 'osm:N:1', name: 'Caffè', coordinate: { latitude: 45.071, longitude: 7.685 }, source: 'Test', attributions: [] };
const museum: Place = { id: 'osm:N:2', name: 'Museo', coordinate: { latitude: 45.068, longitude: 7.693 }, source: 'Test', attributions: [] };
const porta: Stop = { id: '470', code: '470', name: 'Porta Nuova', coordinate: { latitude: 45.062, longitude: 7.678 }, lines: ['4'] };

/** Replays actions and returns what each transition asked the history to record. */
function visits(...actions: TaskAction[]) {
  const recorded: string[] = [];
  const history = { record: async (item: HistoryInput) => { recorded.push(`${item.kind}:${item.kind === 'query' ? item.text : item.kind === 'stop' ? item.stop.id : item.place.id}`); } };
  actions.reduce((state: TaskState, action) => {
    const next = taskReducer(state, action);
    recordVisit(state, next, history);
    return next;
  }, initialTaskState);
  return recorded;
}

test('opening a place, a stop or directions records it once; going back records nothing', () => {
  assert.deepEqual(visits(
    { type: 'focusSearch' }, { type: 'openPlace', place: cafe },
    { type: 'beginRoute', viewport, locating: false },
    { type: 'setTravelMode', mode: 'bicycle' }, { type: 'toggleSettings' }, { type: 'back' },
    { type: 'back' }, { type: 'back' },
  ), ['place:osm:N:1', 'route:osm:N:1']);
  assert.deepEqual(visits(
    { type: 'openTab', tab: 'transit' }, { type: 'openStop', stop: porta },
    { type: 'beginRoute', destination: museum, viewport, locating: false },
    { type: 'editEndpoint', endpoint: 'destination' }, { type: 'setDestination', place: cafe }, { type: 'back' },
  ), ['stop:470', 'route:osm:N:2', 'route:osm:N:1']);
});
