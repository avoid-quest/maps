import { ORIGIN_LABELS } from '../../domain/route-endpoints';
import type { Coordinate } from '../../domain/types';
import type { SavedJourney } from '../../services/saved-travel';
import { pointAsPlace } from '../../services/coordinate-query';
import type { PinNames } from '../../services/pin-names';
import { coordinateText } from '../places/place-sharing';
import { romeDateTime } from '../../services/transit-time';
import { italianDate, journeyDate, journeyDistance, journeyDuration, journeyTime } from './journey-presentation';
import { TRAVEL_MODES } from './travel-modes';

/** A restored origin has a coordinate ID after a swap, even for an address
 * or a named station. Only show raw coordinates for a genuinely unnamed pin. */
export function endpointText(name: string, coordinate: Coordinate, pinned = false, names?: PinNames | null) {
  if (pinned && name === ORIGIN_LABELS.device) return ORIGIN_LABELS.initial;
  return name === ORIGIN_LABELS.map || name === 'Punto scelto sulla mappa'
    ? names?.get(pointAsPlace(coordinate).id) ?? coordinateText({ name, coordinate }) : name;
}

export function journeyTitle({ originLabel, destinationLabel, query }: SavedJourney, names?: PinNames | null) {
  return endpointText(originLabel, query.from, false, names) + ' → ' + endpointText(destinationLabel, query.to, false, names);
}

/** Both the row and its removal prompt must distinguish two saved requests
 * that currently happen to return the same departure. */
export function journeyDescription({ plan, query }: SavedJourney) {
  const mode = TRAVEL_MODES.find(item => item.id === plan.mode)!.label;
  const duration = journeyDuration(plan.durationSeconds);
  if (plan.mode !== 'transit') return [mode, journeyDistance(plan.distanceMeters), duration].join(' · ');
  const rides = plan.legs.filter(leg => leg.transitLeg);
  const lines = rides.filter(leg => !leg.interlineWithPreviousLeg).map(leg => leg.line).filter(Boolean).join(' → ');
  const cancelled = rides.some(leg => leg.timingStatus === 'cancelled');
  const when = query.transitTime;
  const start = plan.departureAt && romeDateTime(new Date(plan.departureAt)).date;
  const endsNextDay = plan.arrivalAt && start && romeDateTime(new Date(plan.arrivalAt)).date !== start;
  const schedule = plan.departureAt ? journeyTime(plan.departureAt) + '–' + journeyTime(plan.arrivalAt)
    + (endsNextDay ? ' del ' + journeyDate(plan.arrivalAt!) : '') : null;
  const request = when.kind === 'now' ? null
    : (when.kind === 'arrive-by' ? 'Arrivo entro le ' : 'Partenza dalle ') + when.time.slice(0, 5)
      + (when.date === start ? '' : ' del ' + italianDate(when.date));
  return [
    cancelled ? 'Corsa cancellata alla consultazione' : null,
    rides.length ? lines || mode : 'Solo a piedi',
    plan.departureAt ? journeyDate(plan.departureAt) : null, schedule, duration, request,
  ].filter(Boolean).join(' · ');
}
