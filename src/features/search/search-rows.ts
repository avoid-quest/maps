import type { Place, SearchResult, Stop } from '../../domain/types';
import { distanceMeters, normalize } from '../../services/geo';
import { stopTitle, timetableTarget, type TransitSearch } from '../../services/transit-search';
import { getRailPilotStation } from '../../services/transitous-stations';
import { lineType } from '../../transit-data/stop-catalog';

/** One row of the search list: a group heading, a place (venue, address, street, area) or a GTT stop. */
export type SearchRow =
  | { kind: 'section'; key: string; title: string }
  | { kind: 'place'; key: string; place: Place }
  | { kind: 'stop'; key: string; stop: Stop; line?: string };

const stopKey = (name: string) => normalize(name).replace(/^metro /, '').replace(/ cap$/, '');

/** A timetable request gets a clearly labelled board action. Merely
 * searching or choosing a station by name opens no network board. */
export function railBoardShortcut(place: Place, query: string) {
  if (!place.id.startsWith('rail:')) return;
  const text = normalize(query);
  if (timetableTarget(text) === text) return;
  const station = getRailPilotStation(place.id.slice(5));
  if (!station) return;
  const event = /(?:^| )arriv[oi](?: |$)/.test(text) ? 'arrival' as const : 'departure' as const;
  return { station, event, label: event === 'arrival' ? 'Arrivi · Transitous' : 'Partenze · Transitous' };
}

/** Prefer a boarding point with departures over its duplicate, non-interactive geocoder pin. */
export function withBoardingPoints(result: SearchResult, transit: TransitSearch): SearchResult {
  if (!transit.named.length) return result;
  const places = result.places.filter(place => {
    const platform = place.category === 'platform';
    if (!place.id.startsWith('osm:') || (!platform && place.category !== 'bus_stop' && place.category !== 'tram_stop')) return true;
    const type = place.category === 'tram_stop' ? 0 : 3;
    // A generic public_transport platform has no mode. Require a much closer
    // boarding point before replacing it with the stop that has departures.
    return !transit.named.some(stop => stopKey(place.name) === stopKey(stopTitle(stop)) &&
      distanceMeters(place.coordinate, stop.coordinate) <= (platform ? 25 : 65) &&
      stop.lines.some(line => {
        const mode = lineType(line);
        return platform ? mode === 0 || mode === 3 : mode === type;
      }));
  });
  return places.length === result.places.length ? result : { ...result, places };
}

/** A named stop near the best match belongs on the first screen, ahead of incidental businesses. */
export function stopsAfter(places: readonly Place[], transit: TransitSearch, term: string): number {
  if (transit.code || transit.line || transit.explicit || !places.length) return 0;
  const key = stopKey(term).replace(/^torino | (?:a )?torino$/g, '');
  const first = places[0]!;
  const landmark = first.category === 'attraction' ? stopKey(first.name) : '';
  const nearby = transit.named.some(stop => {
    const name = stopKey(stopTitle(stop));
    return (name === key || (name === landmark && landmark.startsWith(key + ' '))) &&
      distanceMeters(first.coordinate, stop.coordinate) < 1500;
  });
  // Keep the square and its boarding points together, ahead of incidental
  // paths or a castle in a different neighbourhood with the same name.
  return nearby ? (first.category === 'square' ? 1 : 2) : places.length;
}

/** Exact codes and lines lead. Generic name matches share space with nearby places. */
export function searchRows(places: readonly Place[], transit: TransitSearch, term = ''): SearchRow[] {
  const lead: SearchRow[] = [];
  if (transit.code) lead.push({ kind: 'stop', key: `code:${transit.code.id}`, stop: transit.code });
  const line: SearchRow[] = transit.line?.stops.length ? [
    { kind: 'section', key: `line:${transit.line.name}`, title: `Linea ${transit.line.name} · fermate vicine` },
    ...transit.line.stops.map(stop => ({ kind: 'stop' as const, key: `line:${transit.line!.name}:${stop.id}`, stop, line: transit.line!.name })),
  ] : [];
  const named: SearchRow[] = transit.named.map(stop => ({ kind: 'stop', key: `named:${stop.id}`, stop }));
  const placeRows: SearchRow[] = places.map(place => ({ kind: 'place', key: `place:${place.id}`, place }));
  const kinds = [lead.length, line.length, named.length, placeRows.length].filter(Boolean).length;
  const heading = (key: string, title: string, rows: SearchRow[]): SearchRow[] =>
    rows.length && kinds > 1 ? [{ kind: 'section', key, title }, ...rows] : rows;
  const stopsFirst = transit.explicit;
  const lineFirst = transit.preferLine && line.length;
  const code = heading('section:code', lineFirst ? 'Fermata per codice' : 'Fermata', lead);
  const split = !transit.code && !transit.line && !stopsFirst ? stopsAfter(places, transit, term) : places.length;
  return [
    ...(lineFirst ? [] : code),
    ...line,
    ...(lineFirst ? code : []),
    ...(stopsFirst ? heading('section:stops', 'Fermate', named) : []),
    ...heading('section:places', 'Luoghi e indirizzi', placeRows.slice(0, split)),
    ...(stopsFirst ? [] : heading('section:stops', 'Fermate', named)),
    ...heading('section:more', 'Altri luoghi', placeRows.slice(split)),
  ];
}

/** Results that a user can open (headings excluded). */
export const searchRowCount = (rows: readonly SearchRow[]) => rows.filter(row => row.kind !== 'section').length;

/** Two characters start a search; a one-character stop code or line ("4", "9") also does. */
export const showsSearch = (term: string, transit: TransitSearch) => term.length >= 2 || !!transit.code || !!transit.line;

/**
 * Stops the map pins for a search (every listed stop) and the ones a submitted search frames: the
 * stops that lead the list (code, line, or names after "fermata"), else name matches when no place matched.
 */
export function searchMapStops(transit: TransitSearch, placeCount: number): { pinned: Stop[]; framed: Stop[] } {
  const unique = (stops: Stop[]) => stops.filter((stop, index) => stops.findIndex(other => other.id === stop.id) === index);
  const lead = unique([...(transit.code ? [transit.code] : []), ...(transit.line?.stops ?? [])]);
  const pinned = unique([...lead, ...transit.named]);
  const framed = transit.preferLine && transit.line?.stops.length ? transit.line.stops
    : lead.length ? lead : transit.explicit || !placeCount ? transit.named : [];
  return { pinned, framed };
}
