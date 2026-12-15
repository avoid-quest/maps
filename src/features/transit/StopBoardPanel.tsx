import { useState, type ReactNode } from 'react';
import { ActivityIndicator, useWindowDimensions, View } from 'react-native';
import { Text } from '../../ui/Text';
import type { Stop, TransitAlert } from '../../domain/types';
import { boardDepartures, MATO_URL } from '../../services/mato-transit';
import { useThemeColors } from '../../theme';
import { Button, Chip, Display, Divider, EmptyState, IconButton, Notice, Num, SectionHeader, TransitLineBadge, transitModeFromLineName, useHairlines } from '../../ui';
import { useSheet } from '../app/sheet';
import { detailDistance } from '../map/distance-reference';
import { useDistanceReference } from '../map/useDistanceReference';
import { journeyTime } from '../planner/journey-presentation';
import { boardStale, boardStatus, departureDay, departureGroups, departureView, visibleDepartures, type DepartureGroup, type DepartureTone } from './departure-status';
import type { JourneyBoardEvent } from './journey-board';
import { boardAlerts, visibleAlertGroups } from './service-alerts';
import type { StopBoardState } from './useStopBoard';

export function StopBoardPanel({ stop, lines, state, now, onLink, onDirections, actions, updateLine, line, selectLine, visit }: {
  stop: Stop; lines: string[]; state: StopBoardState; now: number; onLink: (url: string) => void; onDirections: () => void;
  actions?: ReactNode;
  updateLine?: ReactNode;
  line?: string;
  /** null for a journey without a unique stop event. Ordinary boards omit this. */
  visit?: JourneyBoardEvent | null;
  selectLine(line?: string): void;
}) {
  const [allRows, setAllRows] = useState(false);
  const { boardSection, inspectBoard, collapse, requested } = useSheet();
  const showAlerts = boardSection === 'alerts';
  const showLines = boardSection === 'lines';
  const { width, fontScale } = useWindowDimensions();
  // Allow for sheet insets and row padding before sizing the right-hand clock.
  const room = (Math.min(width, 434) - 56) / fontScale;
  const compact = room < 280;
  const reference = useDistanceReference();
  const distance = detailDistance(reference, stop.coordinate);
  const { board, loading, error, offline, refresh } = state;
  const rows = board ? visibleDepartures(board, now, line) : [];
  const stale = !!board && boardStale(board, now);
  const status = board && boardStatus(board, rows, now, error ? offline ? 'offline' : 'failed' : undefined);
  const alerts = board?.alerts ?? [];
  const count = alerts.length;
  const bulletin = boardAlerts(alerts, stop.code, line);
  const secondarySave = compact || count > 0 || (line?.length ?? 0) > 3;
  const operators = [...new Set(rows.flatMap(row => row.operator ? [row.operator] : []))];
  const select = (value?: string) => {
    if (boardSection) collapse();
    setAllRows(false);
    selectLine(value);
  };
  return <View className="gap-1">
    <View className="flex-row flex-wrap items-center gap-1 px-4">
      <View className="min-w-20 flex-1">
        {stop.code ? <Text accessibilityLabel={`Fermata ${stop.code}${distance ? `, ${distance.spoken}` : ''}`} className="text-sm text-secondary">
          Fermata <Num className="text-sm text-primary">{stop.code}</Num>
        </Text> : null}
        {distance ? <Num className="text-sm text-secondary">{distance.label}</Num> : null}
      </View>
      {compact ? <IconButton icon="walk-outline" label="Raggiungi la fermata a piedi" onPress={onDirections} />
        : <Button variant="quiet" icon="walk-outline" accessibilityLabel="Raggiungi la fermata a piedi" onPress={onDirections}>A piedi</Button>}
      <IconButton icon="refresh-outline" label="Aggiorna partenze" busy={loading} onPress={refresh} />
      {actions}
    </View>
    {visit && !boardSection ? <View className="px-4" accessible accessibilityLabel={[visit.title, visit.direction, visit.status].filter(Boolean).join(', ')}>
      <Text className={`text-sm font-semibold leading-5 ${visit.tone === 'disruption' ? 'text-cancelled' : 'text-primary'}`}>{visit.title}</Text>
      {visit.direction ? <Text numberOfLines={compact && requested !== 'full' ? 1 : undefined} className="text-sm leading-5 text-secondary">{visit.direction}</Text> : null}
      {visit.tone !== 'disruption' && (visit.tone !== 'scheduled' || requested === 'full') ?
        <Text className={`text-sm leading-5 ${visit.tone === 'caution' ? 'text-caution' : 'text-secondary'}`}>{visit.status}</Text> : null}
    </View> : null}
    {(visit !== undefined || line || lines.length > 1 || count > 0 || showAlerts || (!secondarySave && updateLine)) ? <View className="flex-row flex-wrap items-center gap-x-1 px-4">
      {visit !== undefined && !boardSection ? <Text accessibilityRole="header" className="pr-1 text-sm font-semibold leading-5 text-primary">Passaggi da ora</Text> : null}
      {line ? <Chip label={`Linea ${line}`} icon="close" selected accessibilityLabel={`Linea ${line}, mostra tutte le linee`} onPress={() => select()} />
        : lines.length > 1 ? <Button compact icon="options-outline" variant="quiet" accessibilityLabel={showLines ? 'Chiudi filtro' : 'Filtra per linea'}
          onPress={() => showLines ? collapse() : inspectBoard('lines')}>{showLines ? 'Chiudi filtro' : 'Filtra linee'}</Button> : null}
      {!secondarySave && !boardSection ? updateLine : null}
      {count > 0 || showAlerts ? <Button icon="warning-outline" variant="quiet" compact={!!line || visit !== undefined}
        accessibilityLabel={!showAlerts && bulletin.spoken ? bulletin.spoken : undefined}
        onPress={() => showAlerts ? collapse() : inspectBoard('alerts')}>
        {showAlerts ? 'Nascondi avvisi' : bulletin.label}
      </Button> : null}
    </View> : null}
    {showLines ? <View className="flex-row flex-wrap gap-2 px-4">
      {lines.map(name => <Chip key={name} label={name} accessibilityLabel={`Solo linea ${name}`} onPress={() => select(name)} />)}
    </View> : null}
    {showAlerts && board ? <ServiceAlerts fetchedAt={board.fetchedAt} groups={bulletin.groups} total={count} onLink={onLink} /> : null}
    {!board && loading ? <BoardLoading label="Cerco i prossimi passaggi…" /> : null}
    {!board && error ? <View className="px-4">
      <Notice tone={offline ? 'caution' : 'danger'} text={error} action="Riprova" onAction={refresh} />
    </View> : null}
    {board && status ? <>
      <View className="flex-row items-center gap-2 px-4">
        <Text accessibilityLiveRegion="polite" className={`flex-1 text-sm leading-5 ${status.caution ? 'text-caution' : 'text-secondary'}`}>{status.text}</Text>
        {error ? <Button compact variant="quiet" icon="refresh-outline" onPress={refresh}>Riprova</Button> : null}
      </View>
      {board.incomplete ? <View className="px-4">
        <Notice tone="caution" text="Dati incompleti: alcune partenze ricevute da MATO non erano leggibili e non sono mostrate." />
      </View> : null}
      {rows.length ? <>
        <View>{departureGroups(allRows ? rows : rows.slice(0, 5)).map(group =>
          <DepartureRow key={group.departure.id} group={group} now={now} room={room} stale={stale} />)}</View>
        {rows.length > 5 ? <View className="self-start px-4">
          <Button icon={allRows ? 'chevron-up' : 'chevron-down'} variant="quiet" onPress={() => setAllRows(value => !value)}>
            {allRows ? 'Mostra meno' : `Altri passaggi (${rows.length - 5})`}
          </Button>
        </View> : null}
      </> : boardDepartures(board, line).length ? <EmptyState icon="time-outline" title="Partenze in elenco già passate"
        description="Aggiorna per vedere le prossime partenze." />
        : <EmptyState icon="time-outline" title={line ? `Nessun passaggio della linea ${line}` : 'Nessun passaggio in elenco'}
          description={board.incomplete ? 'Alcune partenze ricevute da MATO non erano leggibili. Riprova o verifica sul posto.'
            : 'MATO non indica partenze da questa fermata nelle prossime 24 ore. Verifica gli avvisi sul posto.'} />}
    </> : null}
    {secondarySave && updateLine && !boardSection ? <View className="self-start px-4">{updateLine}</View> : null}
    {board ? <View className="gap-1 px-4">
      {operators.length ? <Text className="text-sm leading-5 text-secondary">Operatore: {operators.join(', ')}</Text> : null}
      <Text className="min-h-12 py-2 text-sm leading-5 text-secondary underline" accessibilityRole="link" onPress={() => onLink(MATO_URL)}>
        Partenze e avvisi: MATO / 5T (Muoversi a Torino)
      </Text>
    </View> : null}
    {board && !count && !showAlerts ? <>
      <Divider />
      <SectionHeader title="Avvisi di servizio" />
      <Text className="px-4 text-sm leading-5 text-secondary">Nessun avviso MATO per questa fermata alle <Num className="text-sm text-secondary">{journeyTime(board.fetchedAt)}</Num>.</Text>
    </> : null}
  </View>;
}

function AlertCard({ alert, onLink }: { alert: TransitAlert; onLink: (url: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const long = alert.description?.length > 200;
  const collapsed = long && !expanded;
  const action = collapsed ? 'Leggi tutto' : 'Riduci testo';
  return <View className="gap-1 rounded-2xl bg-caution-subtle p-4">
    <Text className="text-base font-semibold text-primary">{alert.title}</Text>
    {alert.description ? <Text className="text-sm leading-5 text-primary" numberOfLines={collapsed ? 3 : undefined}>{alert.description}</Text> : null}
    {long || alert.url ? <View className="flex-row flex-wrap gap-x-1">
      {long ? <Button compact variant="quiet" icon={collapsed ? 'chevron-down' : 'chevron-up'}
        accessibilityLabel={`${action} · ${alert.title}`} onPress={() => setExpanded(value => !value)}>{action}</Button> : null}
      {alert.url ? <Button compact variant="quiet" role="link" icon="open-outline"
        accessibilityLabel={`Apri la fonte · ${alert.title}`} onPress={() => onLink(alert.url!)}>Fonte</Button> : null}
    </View> : null}
  </View>;
}

const ALERT_PAGE = 30;

function ServiceAlerts({ fetchedAt, groups, total, onLink }: {
  fetchedAt: number; groups: ReturnType<typeof boardAlerts>['groups']; total: number; onLink: (url: string) => void;
}) {
  const [limit, setLimit] = useState(ALERT_PAGE);
  return <View className="gap-3 px-4">
    <Text className="text-sm leading-5 text-secondary">Avvisi MATO consultati alle <Num className="text-sm text-secondary">{journeyTime(fetchedAt)}</Num></Text>
    {groups.length ? visibleAlertGroups(groups, limit).map(group => <View key={group.title} className="gap-2">
      <Text accessibilityRole="header" className="text-base font-semibold text-primary">{group.title}</Text>
      {group.alerts.map(alert => <AlertCard key={alert.id} alert={alert} onLink={onLink} />)}
    </View>) : <Text className="text-sm leading-5 text-secondary">Nessun avviso alla consultazione.</Text>}
    {total > limit ? <Button variant="quiet" icon="chevron-down" onPress={() => setLimit(value => value + ALERT_PAGE)}>
      {`Altri avvisi (${total - limit})`}
    </Button> : null}
  </View>;
}

function BoardLoading({ label }: { label: string }) {
  const colors = useThemeColors();
  return <View accessibilityLiveRegion="polite" className="flex-row items-center gap-3 px-4 py-2"><ActivityIndicator color={colors.action} /><Text className="flex-1 text-sm text-secondary">{label}</Text></View>;
}

/** Text colour for a row's written state; the state is always spelled out, never carried by colour alone. */
const TONE_CLASS: Record<DepartureTone, string> = {
  prediction: 'text-primary', scheduled: 'text-scheduled', stale: 'text-stale', cancelled: 'text-cancelled font-semibold',
};

/** Every timetable time remains readable and announced. A larger type size moves the time above the destination. */
function DepartureRow({ group: { departure, times }, now, room, stale }: { group: DepartureGroup; now: number; room: number; stale: boolean }) {
  const hairlines = useHairlines();
  const view = departureView(departure, now, stale);
  const tone = TONE_CLASS[view.tone];
  const day = departureDay(view.at, now);
  const clocks = times?.map(at => journeyTime(at)) ?? [view.time];
  const compact = room < 280;
  // Leave the direction beside the next departure even when the remaining
  // times would wrap onto a second or third line above it.
  const later = compact && (room < 192 || clocks.length > 2 || departure.line.length > 3) ? clocks.slice(1) : [];
  const spoken = view.countdown !== undefined ? `tra ${view.countdown} ${view.countdown === 1 ? 'minuto' : 'minuti'}`
    : view.tone === 'cancelled' ? '' : clocks.map(time => /^\d|^~/.test(time) ? `alle ${time.replace('~', 'circa ')}` : time).join(', ');
  const label = times && times.length > 1 ? 'Orari programmati' : view.label;
  const accessibility = [`Linea ${departure.line}`, departure.headsign || 'direzione non indicata', label, view.detail, day, spoken].filter(Boolean).join(', ');
  const badge = <TransitLineBadge line={departure.line} mode={departure.mode ?? transitModeFromLineName(departure.line)} color={departure.color} textColor={departure.textColor} />;
  const clock = <View className={compact ? 'flex-row flex-wrap items-baseline gap-x-3' : 'min-w-14 items-end'}>
    {day ? <Text className="text-sm font-medium text-secondary">{day}</Text> : null}
    {view.countdown !== undefined ? <View className="flex-row items-baseline gap-1">
      <Display size={30} className="text-primary">{view.countdown}</Display>
      <Num className="text-sm text-primary">min</Num>
    </View> : (later.length ? clocks.slice(0, 1) : clocks).map((time, index) => <Num key={times?.[index] ?? time} className={`text-xl ${tone}`}>{time}</Num>)}
  </View>;
  return <View accessible accessibilityLabel={accessibility} style={hairlines.bottom}
    className={compact ? 'gap-1 px-4 py-2' : 'min-h-14 flex-row items-center gap-2 px-4 py-1.5'}>
    {compact ? <View className="flex-row flex-wrap items-center justify-between gap-x-2">{badge}{clock}</View> : badge}
    <View className={compact ? 'min-w-0' : 'min-w-0 flex-1'}>
      <Text className="text-base font-medium leading-5 text-primary">{departure.headsign || 'Direzione non indicata'}</Text>
      {later.length ? <View className="flex-row flex-wrap items-baseline gap-x-3">
        <Text className="text-sm text-secondary">Poi</Text>
        {later.map((time, index) => <Num key={times![index + 1]} className={`text-lg ${tone}`}>{time}</Num>)}
      </View> : null}
      <Text className={`mt-0.5 text-sm ${view.tone === 'scheduled' ? 'text-secondary' : tone}`}>{label}</Text>
      {view.detail ? <Text className="mt-0.5 text-sm text-secondary">{view.detail}</Text> : null}
    </View>
    {!compact ? clock : null}
  </View>;
}
