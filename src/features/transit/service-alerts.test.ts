import test from 'node:test';
import assert from 'node:assert/strict';
import type { TransitAlert } from '../../domain/types';
import { boardAlerts, visibleAlertGroups } from './service-alerts';

function alert(id: string, scope: 'stop' | 'route' | 'general', ...lines: string[]): TransitAlert {
  return { id, title: id, description: '', source: 'GTT', target: { scope, lines } };
}
const all = [
  alert('city', 'general'), alert('other', 'route', '13+'), alert('pole', 'stop'),
  alert('shared', 'stop', '13', '15'), alert('line', 'route', '13'),
];

test('a filtered stop leads with selected-line alerts and keeps every other bulletin exactly once', () => {
  const { groups, label, spoken } = boardAlerts(all, '472', '13');
  assert.equal(label, 'Avvisi (2)');
  assert.equal(spoken, 'Avvisi per la linea 13 (2), 5 in totale');
  assert.deepEqual(groups.map(group => [group.title, ...group.alerts.map(item => item.id)]), [
    ['Linea 13', 'shared', 'line'], ['Fermata 472', 'pole'], ['Linee della fermata', 'other'], ['Altri avvisi GTT', 'city'],
  ]);
  assert.deepEqual(boardAlerts(all, '472', '13+').groups[0]!.alerts.map(item => item.id), ['other']);
  assert.deepEqual(boardAlerts(all, '472', '15').groups[0]!.alerts.map(item => item.id), ['shared']);
});

test('general and stop-wide alerts stay reachable without reporting unrelated disruptions for a selected line', () => {
  const filtered = boardAlerts(all, '472', '18');
  assert.equal(filtered.label, 'Avvisi GTT');
  assert.equal(filtered.spoken, 'Avvisi GTT (5)');
  assert.deepEqual(filtered.groups.map(group => group.title), ['Fermata 472', 'Linee della fermata', 'Altri avvisi GTT']);
  const ordinary = boardAlerts(all, '472');
  assert.equal(ordinary.label, 'Avvisi (5)');
  assert.deepEqual(ordinary.groups.flatMap(group => group.alerts.map(item => item.id)), ['pole', 'shared', 'other', 'line', 'city']);
  assert.deepEqual(boardAlerts([], '472').groups, []);
});

test('pagination follows relevance, counts the complete list and preserves every bulletin across a group boundary', () => {
  const rows = [...Array.from({ length: 32 }, (_, index) => alert('agency' + index, 'general')), ...all];
  const board = boardAlerts(rows, '472', '13');
  assert.equal(board.spoken, 'Avvisi per la linea 13 (2), 37 in totale');
  const first = visibleAlertGroups(board.groups, 30).flatMap(group => group.alerts);
  assert.equal(first.length, 30);
  assert.deepEqual(first.slice(0, 4).map(row => row.id), ['shared', 'line', 'pole', 'other']);
  const next = visibleAlertGroups(board.groups, 60).flatMap(group => group.alerts);
  assert.deepEqual(next.slice(0, 30), first);
  assert.equal(new Set(next).size, 37);
  assert.deepEqual(visibleAlertGroups(board.groups, 2).map(group => group.title), ['Linea 13']);
});
