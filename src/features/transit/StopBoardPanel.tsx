import { useState, type ReactNode } from 'react';
import { TRANSITOUS_PRIVACY_NOTES } from '../../services/transitous';
import type { TransitousConsentSnapshot } from '../../services/transitous-consent';
import { ProviderBoardView, TransitousDisclosure } from './ProviderBoard';
import { boardModeBadge, transitousFallbackOffered } from './provider-board';
import type { ProviderBoardState } from './useProviderBoard';
import { ActivityIndicator, Platform, Switch, useWindowDimensions, View } from 'react-native';
import { Text } from '../../ui/Text';
import type { Stop, TransitAlert } from '../../domain/types';
import { GTT_URL } from '../../transit-data/board-model';
import { STOP_LIVE_DISCLOSURE, STOP_LIVE_SETTING } from '../../transit-data/stop-live';
import { transitAlertWarnings } from '../../domain/transit-alert-freshness';
import { useThemeColors } from '../../theme';
import { Button, Chip, Disclosure, Display, Divider, EmptyState, IconButton, Notice, Num, SectionHeader, switchColors, TransitLineBadge, transitModeFromLineName, useHairlines } from '../../ui';
import { useSheet } from '../app/sheet';
import { detailDistance } from '../map/distance-reference';
import { useDistanceReference } from '../map/useDistanceReference';
import { journeyDate, journeyTime } from '../planner/journey-presentation';
import { boardTiming, departureDay, departureGroups, rowPresentation, rowStatusLines, visibleRows, type DepartureGroup, type RowPresentation } from './departure-status';
import type { JourneyBoardEvent } from './journey-board';
import { boardAlerts, visibleAlertGroups } from './service-alerts';
import type { useStopBoard } from './useStopBoard';

type BoardState = ReturnType<typeof useStopBoard>;
export interface TransitousFallback {
  /** The board's online source is currently Transitous. */
  shown: boolean;
  consent: TransitousConsentSnapshot;
  board: ProviderBoardState;
  open(): void;
  close(): void;
  accept(): void;
}
export function StopBoardPanel({ stop, state, now, onLink, onDirections, actions, updateLine, transitous, line, selectLine, visit }: {
  stop: Stop; state: BoardState; now: number; onLink: (url: string) => void; onDirections: () => void;
  actions?: ReactNode;
  updateLine?: ReactNode;
  transitous: TransitousFallback;
  line?: string;
  /** null for a journey without a unique stop event. Ordinary boards omit this. */
  visit?: JourneyBoardEvent | null;
  selectLine(line?: string): void;
}) {
  const [asking, setAsking] = useState(false);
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
  const { board, alerts, arrivalsLoading, alertsLoading, arrivalsError, alertsError, refreshArrivals, refreshAlerts, schedules, updateSchedules, setSchedulesWifiOnly, setStopLive } = state;
  const rows = board ? visibleRows(board.rows, now) : [];
  const timing = board && boardTiming(board, rows, arrivalsLoading, arrivalsError);
  const actionable = board?.notices.find(notice => notice.action);
  const scheduleAction = schedules.updateSupported ? { action: 'Aggiorna orari', onAction: updateSchedules }
    : board && board.schedule.coverage !== 'covered' ? { action: 'Verifica su GTT', onAction: () => onLink(GTT_URL) } : {};
  const count = alerts?.alerts.length ?? 0;
  const bulletin = boardAlerts(alerts?.alerts ?? [], stop.code, line);
  const secondarySave = compact || count > 0 || (line?.length ?? 0) > 3;
  const alertWarnings = alerts ? transitAlertWarnings(alerts.sourceUpdatedAt, now, alerts.warnings) : [];
  const staleAlerts = !!alerts && (!!alertsError || now - alerts.fetchedAt > 300_000 || !!alertWarnings.length);
  const caution = staleAlerts ? ' · da verificare' : '';
  const select = (value?: string) => {
    if (boardSection) collapse();
    setAllRows(false);
    selectLine(value);
  };
  return <View className="gap-1">
    <View className="flex-row flex-wrap items-center gap-1 px-4">
      <View className="min-w-20 flex-1">
        <Text accessibilityLabel={`Fermata ${stop.code}${distance ? `, ${distance.spoken}` : ''}`} className="text-sm text-secondary">
          Fermata <Num className="text-sm text-primary">{stop.code}</Num>
        </Text>
        {distance ? <Num className="text-sm text-secondary">{distance.label}</Num> : null}
      </View>
      {compact ? <IconButton icon="walk-outline" label="Raggiungi la fermata a piedi" onPress={onDirections} />
        : <Button variant="quiet" icon="walk-outline" accessibilityLabel="Raggiungi la fermata a piedi" onPress={onDirections}>A piedi</Button>}
      {transitous.shown ? null : <IconButton icon="refresh-outline" label="Aggiorna arrivi" busy={arrivalsLoading} onPress={refreshArrivals} />}
      {actions}
    </View>
    {visit && !boardSection ? <View className="px-4" accessible accessibilityLabel={[visit.title, visit.direction, visit.status].filter(Boolean).join(', ')}>
      <Text className={`text-sm font-semibold leading-5 ${visit.tone === 'disruption' ? 'text-cancelled' : 'text-primary'}`}>{visit.title}</Text>
      {visit.direction ? <Text numberOfLines={compact && requested !== 'full' ? 1 : undefined} className="text-sm leading-5 text-secondary">{visit.direction}</Text> : null}
      {visit.tone !== 'disruption' && (visit.tone !== 'scheduled' || requested === 'full') ?
        <Text className={`text-sm leading-5 ${visit.tone === 'caution' ? 'text-caution' : 'text-secondary'}`}>{visit.status}</Text> : null}
    </View> : null}
    {transitous.shown ? <>
      <View className="gap-2 px-4">
        <Notice text={visit !== undefined ? "Passaggi da ora su Transitous. Le partenze GTT sono nascoste." : "Orari di Transitous. Le partenze GTT sono nascoste."} action="Torna a GTT" onAction={transitous.close} />
      </View>
      {!transitous.consent.accepted
        ? <View className="px-4"><TransitousDisclosure text={TRANSITOUS_PRIVACY_NOTES.stopFallback} onAccept={transitous.accept} onCancel={transitous.close} onLink={onLink} /></View>
        : <ProviderBoardView state={transitous.board} now={now} onLink={onLink} emptyTitle="Nessuna partenza da mostrare" />}
    </> : <>
      {(visit !== undefined || line || stop.lines.length > 1 || count > 0 || showAlerts || (!secondarySave && updateLine)) ? <View className="flex-row flex-wrap items-center gap-x-1 px-4">
        {visit !== undefined && !boardSection ? <Text accessibilityRole="header" className="pr-1 text-sm font-semibold leading-5 text-primary">Passaggi da ora</Text> : null}
        {line ? <Chip label={`Linea ${line}`} icon="close" selected accessibilityLabel={`Linea ${line}, mostra tutte le linee`} onPress={() => select()} />
          : stop.lines.length > 1 ? <Button compact icon="options-outline" variant="quiet" accessibilityLabel={showLines ? 'Chiudi filtro' : 'Filtra per linea'}
            onPress={() => showLines ? collapse() : inspectBoard('lines')}>{showLines ? 'Chiudi filtro' : 'Filtra linee'}</Button> : null}
        {!secondarySave && !boardSection ? updateLine : null}
        {count > 0 || showAlerts ? <Button icon="warning-outline" variant="quiet" compact={!!line || visit !== undefined}
          accessibilityLabel={!showAlerts && bulletin.spoken ? bulletin.spoken + caution : undefined}
          onPress={() => showAlerts ? collapse() : inspectBoard('alerts')}>
          {showAlerts ? 'Nascondi avvisi' : bulletin.label + caution}
        </Button> : null}
      </View> : null}
      {showLines ? <View className="flex-row flex-wrap gap-2 px-4">
        {stop.lines.map(name => <Chip key={name} label={name} accessibilityLabel={`Solo linea ${name}`} onPress={() => select(name)} />)}
      </View> : null}
      {showAlerts ? <ServiceAlerts state={state} now={now} groups={bulletin.groups} warnings={alertWarnings} onLink={onLink} /> : null}
      {!board && arrivalsLoading ? <BoardLoading label={schedules.phase === 'preparing' ? 'Preparo gli orari GTT…' : 'Cerco i prossimi passaggi…'} /> : null}
      {!board && arrivalsError ? <View className="px-4">
        <Notice tone="danger" text={arrivalsError} action="Riprova arrivi" onAction={refreshArrivals} />
      </View> : null}
      {board ? <>
        {board.notices.filter(notice => !(timing && notice.code === 'realtime-unavailable')).map(notice =>
          <View key={notice.code} className="px-4"><Notice tone="caution" text={notice.text}
            {...(notice === actionable ? scheduleAction : {})} /></View>)}
        {timing ? <Text accessibilityLiveRegion="polite" className={`px-4 text-sm leading-5 ${timing.caution ? 'text-caution' : 'text-secondary'}`}>
          {timing.text}
        </Text> : null}
        {rows.length ? <>
          <View>{departureGroups(allRows ? rows : rows.slice(0, 5)).map(group =>
            <DepartureRow key={group.row.id} group={group} now={now} room={room} scheduledBoard={!!timing?.scheduled} />)}</View>
          {rows.length > 5 ? <View className="self-start px-4">
            <Button icon={allRows ? 'chevron-up' : 'chevron-down'} variant="quiet" onPress={() => setAllRows(value => !value)}>
              {allRows ? 'Mostra meno' : `Altri passaggi (${rows.length - 5})`}
            </Button>
          </View> : null}
        </> : board.schedule.coverage === 'covered' ? <EmptyState icon="time-outline"
          title={line ? `Nessun passaggio per la linea ${line}` : 'Nessun passaggio in elenco'}
          description="Gli orari disponibili potrebbero essere incompleti. Verifica gli avvisi o cerca un’altra fermata." /> : null}
      </> : null}
      {secondarySave && updateLine && !boardSection ? <View className="self-start px-4">{updateLine}</View> : null}
      {transitousFallbackOffered(board, arrivalsError, now) ? <View className="gap-2 px-4">
        {asking && !transitous.consent.accepted
          ? <TransitousDisclosure text={TRANSITOUS_PRIVACY_NOTES.stopFallback} onAccept={() => { setAsking(false); transitous.accept(); transitous.open(); }} onCancel={() => setAsking(false)} onLink={onLink} />
          : <>
            <Text className="text-sm leading-5 text-secondary">Puoi consultare le partenze di questa fermata su Transitous. Sostituiranno gli orari GTT in questa schermata.</Text>
            <View className="self-start"><Button variant="secondary" icon="search-outline" onPress={() => { if (transitous.consent.accepted) transitous.open(); else setAsking(true); }}>Cerca su Transitous</Button></View>
          </>}
      </View> : null}
      {board ? <View className="gap-1 px-4">
        <Text className="text-sm leading-5 text-secondary">
          Orari GTT <Num className="text-sm text-secondary">{board.schedule.feedVersion}</Num>{board.schedule.sourceUpdatedAt ? ` · fonte aggiornata il ${journeyDate(board.schedule.sourceUpdatedAt)}` : ''}
          {board.realtime.retrievedAt ? <> · consultati alle <Num className="text-sm text-secondary">{journeyTime(board.realtime.retrievedAt)}</Num></> : null}
          {board.realtime.feedUpdatedAt ? <> · dati GTT delle <Num className="text-sm text-secondary">{journeyTime(board.realtime.feedUpdatedAt)}</Num></> : null}
          {board.realtime.retrievedAt && now - board.realtime.retrievedAt > 120_000 ? ' · Da aggiornare' : ''}
        </Text>
        {board.attributions.map(attribution => <Text key={attribution} className="min-h-12 py-2 text-sm leading-5 text-secondary underline"
          accessibilityRole="link" onPress={() => onLink(GTT_URL)}>{attribution}</Text>)}
      </View> : null}
      {!count && !showAlerts && (board || !arrivalsLoading) ? <>
        <Divider />
        <View className="flex-row items-center pr-4">
          <View className="flex-1"><SectionHeader title="Avvisi di servizio" /></View>
          <IconButton icon="refresh-outline" label="Aggiorna avvisi" busy={alertsLoading} onPress={refreshAlerts} />
        </View>
        {alertsLoading && !alerts ? <BoardLoading label="Cerco gli avvisi…" /> : null}
        <ServiceAlerts state={state} now={now} groups={bulletin.groups} warnings={alertWarnings} onLink={onLink} />
      </> : null}
    </>}
    {!transitous.shown && (Platform.OS === 'android' || schedules.updateSupported) ? <View className="px-4">
      <Disclosure title={schedules.refresh.stopLive ? 'Opzioni GTT · tempo reale esteso attivo' : 'Tempo reale e dati GTT'}>
        <Text className="text-sm leading-5 text-secondary">{STOP_LIVE_DISCLOSURE}</Text>
        <SettingSwitch label={STOP_LIVE_SETTING} hint={STOP_LIVE_DISCLOSURE} value={schedules.refresh.stopLive} onChange={setStopLive} />
        <Divider />
        <SettingSwitch label="Aggiorna i dati delle corse solo con Wi-Fi" value={schedules.refresh.wifiOnly} onChange={setSchedulesWifiOnly} />
        <Text className="text-sm leading-5 text-secondary">Arrivi e avvisi usano anche la rete mobile.</Text>
        {schedules.updateSupported ? <>
          <View className="self-start"><Button variant="secondary" icon="cloud-download-outline" disabled={schedules.checking} onPress={updateSchedules}>{schedules.checking ? 'Controllo orari…' : 'Aggiorna orari'}</Button></View>
          {schedules.lastOutcome ? <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-secondary">{SCHEDULE_OUTCOMES[schedules.lastOutcome]}</Text> : null}
        </> : null}
      </Disclosure>
      {schedules.settingsUnsaved ? <Notice tone="danger" text="Opzioni GTT non salvate. Controllale al prossimo avvio." /> : null}
    </View> : null}
  </View>;
}

function AlertCard({ alert, onLink }: { alert: TransitAlert; onLink: (url: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const long = alert.description?.length > 200;
  const collapsed = long && !expanded;
  const action = collapsed ? 'Leggi tutto' : 'Riduci testo';
  return <View className="gap-1 rounded-2xl bg-caution-subtle p-4">
    <Text className="text-base font-semibold text-primary">{alert.title}</Text>
    <Text className="text-sm leading-5 text-primary" numberOfLines={collapsed ? 3 : undefined}>{alert.description}</Text>
    {long || alert.url ? <View className="flex-row flex-wrap gap-x-1">
      {long ? <Button compact variant="quiet" icon={collapsed ? 'chevron-down' : 'chevron-up'}
        accessibilityLabel={`${action} · ${alert.title}`} onPress={() => setExpanded(value => !value)}>{action}</Button> : null}
      {alert.url ? <Button compact variant="quiet" role="link" icon="open-outline"
        accessibilityLabel={`Apri la fonte · ${alert.title}`} onPress={() => onLink(alert.url!)}>Fonte GTT</Button> : null}
    </View> : null}
  </View>;
}

const ALERT_PAGE = 30;

function ServiceAlerts({ state, groups, warnings, now, onLink }: {
  state: BoardState; groups: ReturnType<typeof boardAlerts>['groups']; warnings: string[]; now: number; onLink: (url: string) => void;
}) {
  const { alerts, alertsLoading, alertsError, refreshAlerts } = state;
  const [limit, setLimit] = useState(ALERT_PAGE);
  return <View className="gap-3 px-4">
    {alertsError ? <Notice tone="danger" text={`${alertsError}${alerts ? ' Avvisi conservati, validità non verificata.' : ''}`} action="Riprova avvisi" onAction={refreshAlerts} /> : null}
    {alerts ? <>
      <View className="flex-row items-center">
        <Text className="flex-1 text-sm leading-5 text-secondary">Avvisi consultati il {journeyDate(alerts.fetchedAt)} alle <Num className="text-sm text-secondary">{journeyTime(alerts.fetchedAt)}</Num> · {alerts.source}{alerts.sourceUpdatedAt ? ` · fonte delle ${journeyTime(alerts.sourceUpdatedAt)}` : ''}</Text>
        {alerts.alerts.length ? <IconButton icon="refresh-outline" label="Aggiorna avvisi" busy={alertsLoading} onPress={refreshAlerts} /> : null}
      </View>
      {now - alerts.fetchedAt > 300_000 && !alertsError ? <Notice tone="caution" text="Avvisi da aggiornare. Verifica se sono ancora validi." /> : null}
      {warnings.map((warning, index) => <Notice key={index} tone="caution" text={warning} />)}
      {groups.length ? visibleAlertGroups(groups, limit).map(group => <View key={group.title} className="gap-2">
        <Text accessibilityRole="header" className="text-base font-semibold text-primary">{group.title}</Text>
        {group.alerts.map(alert => <AlertCard key={alert.id} alert={alert} onLink={onLink} />)}
      </View>) : <Text className="text-sm leading-5 text-secondary">Nessun avviso alla consultazione.</Text>}
      {alerts.alerts.length > limit ? <Button variant="quiet" icon="chevron-down" onPress={() => setLimit(value => value + ALERT_PAGE)}>
        {`Altri avvisi (${alerts.alerts.length - limit})`}
      </Button> : null}
    </> : null}
  </View>;
}

function BoardLoading({ label }: { label: string }) {
  const colors = useThemeColors();
  return <View accessibilityLiveRegion="polite" className="flex-row items-center gap-3 px-4 py-2"><ActivityIndicator color={colors.action} /><Text className="flex-1 text-sm text-secondary">{label}</Text></View>;
}

const SCHEDULE_OUTCOMES = {
  current: 'Orari già aggiornati.', installed: 'Nuovi orari installati.', 'not-modified': 'Nessun nuovo orario pubblicato.',
  'outdated-manifest': 'Nessun orario più recente disponibile.', rejected: 'Pacchetto orari non valido: mantenuti gli orari attuali.',
  failed: 'Controllo orari non riuscito: mantenuti gli orari attuali.', 'skipped-network': 'Aggiornamento orari in attesa del Wi-Fi.',
  throttled: 'Orari controllati di recente.',
  unsupported: 'Orari dal pacchetto incluso nell’app: si aggiornano con le nuove versioni. I codici corsa GTT vengono verificati direttamente su gtt.to.it.',
} as const;

function SettingSwitch({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (value: boolean) => void }) {
  const colors = useThemeColors();
  return <View className="min-h-12 flex-row items-center justify-between gap-3">
    <Text className="flex-1 text-base text-primary">{label}</Text>
    <Switch accessibilityLabel={label} accessibilityHint={hint} value={value} onValueChange={onChange} {...switchColors(colors, value)} />
  </View>;
}

/** Text colour for a row's written state; the state is always spelled out, never carried by colour alone. */
function stateClass({ row, live, scheduledHeadline }: RowPresentation): string {
  if (row.realtimeState === 'cancelled') return 'text-cancelled font-semibold';
  if (live) return 'text-live';
  if (row.gtt.realtime === 'stale' && !scheduledHeadline) return 'text-stale';
  return 'text-scheduled';
}

/** Every scheduled time remains readable and announced, even when consecutive
 * trips can share a direction. A larger type size moves the time above the destination. */
function DepartureRow({ group: { row, times }, now, room, scheduledBoard }: {
  group: DepartureGroup; now: number; room: number; scheduledBoard: boolean;
}) {
  const hairlines = useHairlines();
  const view = rowPresentation(row, now);
  const lines = rowStatusLines(view);
  const countdown = view.live ? /^(\d+) min$/.exec(view.timeText)?.[1] : undefined;
  const tone = stateClass(view);
  const day = departureDay(view.at ?? view.row.gtt.frequency?.from, now);
  const clocks = times?.map(at => journeyTime(at)) ?? [view.timeText];
  const compact = room < 280;
  // Leave the direction beside the next departure even when the remaining
  // times would wrap onto a second or third line above it.
  const later = compact && (room < 192 || clocks.length > 2 || (row.line?.length ?? 0) > 3) ? clocks.slice(1) : [];
  const spoken = clocks[0] === '—' ? '' : countdown != null ? `tra ${countdown} ${countdown === '1' ? 'minuto' : 'minuti'}`
    : clocks.map(time => /^\d|^~/.test(time) ? `alle ${time.replace('~', 'circa ')}` : time).join(', ');
  const scheduled = times && times.length > 1 ? 'Orari programmati' : 'Programmato';
  // An old estimate already states its age beside the timetable time.
  const sourceTime = view.row.sourceUpdatedAt !== undefined && !view.scheduledHeadline ? ` · dati delle ${journeyTime(view.row.sourceUpdatedAt)}` : '';
  const provenance = times ? `${scheduled}${scheduledBoard ? '' : ', senza tempo reale'} · GTT` : lines.provenance + sourceTime;
  const status = times ? undefined : lines.status;
  const label = [
    row.line ? `Linea ${row.line}` : 'Linea non indicata', row.headsign || 'direzione non indicata',
    status, times ? `${scheduled}, senza tempo reale · GTT` : provenance, day, spoken, view.note,
  ].filter(Boolean).join(', ');
  const badge = <TransitLineBadge line={row.line ?? '—'} mode={boardModeBadge(row.mode) ?? (row.line ? transitModeFromLineName(row.line) : undefined)} />;
  const clock = <View className={compact ? 'flex-row flex-wrap items-baseline gap-x-3' : 'min-w-14 items-end'}>
    {day ? <Text className="text-sm font-medium text-secondary">{day}</Text> : null}
    {countdown != null ? <View className="flex-row items-baseline gap-1">
      <Display size={30} className="text-live">{countdown}</Display>
      <Num className="text-sm text-live">min</Num>
    </View> : (later.length ? clocks.slice(0, 1) : clocks).map((time, index) => <Num key={times?.[index] ?? time} className={`text-xl ${tone}`}>{time}</Num>)}
  </View>;
  return <View accessible accessibilityLabel={label} style={hairlines.bottom}
    className={compact ? 'gap-1 px-4 py-2' : 'min-h-14 flex-row items-center gap-2 px-4 py-1.5'}>
    {compact ? <View className="flex-row flex-wrap items-center justify-between gap-x-2">{badge}{clock}</View> : badge}
    <View className={compact ? 'min-w-0' : 'min-w-0 flex-1'}>
      <Text className="text-base font-medium leading-5 text-primary">{row.headsign || 'Direzione non indicata'}</Text>
      {later.length ? <View className="flex-row flex-wrap items-baseline gap-x-3">
        <Text className="text-sm text-secondary">Poi</Text>
        {later.map((time, index) => <Num key={times![index + 1]} className={`text-lg ${tone}`}>{time}</Num>)}
      </View> : null}
      {status ? <Text className={`mt-0.5 text-sm ${tone}`}>{status}</Text> : null}
      <Text className="mt-0.5 text-sm text-secondary">{provenance}</Text>
      {view.note ? <Text className="mt-0.5 text-sm leading-5 text-secondary">{view.note}</Text> : null}
    </View>
    {!compact ? clock : null}
  </View>;
}
