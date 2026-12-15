import type { TransitAlert } from '../../domain/types';

type AlertGroup = { title: string; alerts: TransitAlert[] };

/** Mount a bounded list, keeping the complete bulletin available on request. */
export function visibleAlertGroups(groups: AlertGroup[], limit: number) {
  let room = limit;
  return groups.flatMap(group => {
    if (room <= 0) return [];
    const alerts = group.alerts.slice(0, room);
    room -= alerts.length;
    return [{ ...group, alerts }];
  });
}

/** A line filter applies to the departures, not the validity of the stop's
 * other notices or an individual trip. */
export function boardAlerts(alerts: readonly TransitAlert[], code: string, line?: string) {
  const selected: TransitAlert[] = [];
  const stop: TransitAlert[] = [];
  const routes: TransitAlert[] = [];
  const other: TransitAlert[] = [];
  for (const alert of alerts) {
    if (line && alert.target?.lines.includes(line)) selected.push(alert);
    else if (alert.target?.scope === 'stop') stop.push(alert);
    else if (alert.target?.scope === 'route') routes.push(alert);
    else other.push(alert);
  }
  const groups = [
    { title: `Linea ${line}`, alerts: selected },
    { title: code ? `Fermata ${code}` : 'Questa fermata', alerts: stop },
    { title: 'Linee della fermata', alerts: routes },
    { title: 'Altri avvisi', alerts: other },
  ].filter(group => group.alerts.length > 0);
  const count = line ? selected.length : alerts.length;
  return {
    groups,
    label: count ? `Avvisi (${count})` : 'Avvisi',
    spoken: line && count ? `Avvisi per la linea ${line} (${count}), ${alerts.length} in totale`
      : line ? `Avvisi (${alerts.length})` : undefined,
  };
}
