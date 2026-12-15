import { useRef } from 'react';
import { ActivityIndicator, Linking, ScrollView, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { TransitAction } from '../../domain/navigation';
import { navigationLocationForReplan } from '../../domain/navigation';
import { useThemeColors } from '../../theme';
import { Button, Display, IconButton, Notice, Num, Text, TransitLineBadge, transitModeFromLineName, useHairlines } from '../../ui';
import { transitModeFromLeg } from '../../ui/transit-line';
import { useNow } from '../app/useNow';
import { useFeedback } from '../app/feedback';
import { GTT_URL } from '../../transit-data/board-model';
import { journeyTime } from '../planner/journey-presentation';
import { JourneyTimeline } from '../planner/TransitJourney';
import type { useStopBoard } from '../transit/useStopBoard';
import { departureDay } from '../transit/departure-status';
import type { NavigationState } from './navigation-controller';
import { transitFollowLayout } from './guidance-layout';
import { transitTarget } from './transit-map';
import { currentStepKey, followHeadline, liveBoarding, sessionPlan, transitFollowModel, voiceControl, type LiveBoarding } from './transit-follow';
import type { RouteLeg, Stop } from '../../domain/types';

const LIVE_TONE: Record<LiveBoarding['tone'], string> = {
  live: 'text-live', scheduled: 'text-scheduled', caution: 'text-caution', disruption: 'text-cancelled font-semibold', neutral: 'text-secondary',
};
export const FOLLOW_ACTIONS_HEIGHT = 80;

/**
 * Following a transit journey: what to do now, the next boarding with its live provenance, and one
 * large confirmation beside Stop. Nothing here needs a position fix; GPS distance is advisory only.
 */
export function TransitFollowPanel({ state, destination, following, follow, onRecenter, onStop, onRetry, onConfirm, onReplan, onMute, onChromeLayout }: {
  state: NavigationState; following: boolean;
  destination?: string;
  /** Heights of the header and the sheet, so a walking camera anchors the puck between them. */
  onChromeLayout?: (top: number, bottom: number, right?: number) => void;
  follow: { leg: RouteLeg | null; stop: Stop | null; board: ReturnType<typeof useStopBoard> };
  onRecenter: () => void; onStop: () => void; onRetry: () => void; onConfirm: (action: TransitAction) => void; onReplan: () => void;
  /** Mutes or restores spoken announcements of the native session. */
  onMute: () => void;
}) {
  const colors = useThemeColors();
  const { openLink } = useFeedback();
  const hairlines = useHairlines();
  const header = useRef(0);
  const sheet = useRef(0);
  const { width, height, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const arrived = state.snapshot.status === 'arrived';
  const layout = transitFollowLayout(width, height - insets.top - insets.bottom, fontScale, arrived);
  const report = () => onChromeLayout?.(header.current, layout.side ? 0 : sheet.current, layout.side);
  // Passed/missed times are re-evaluated at least every 15 s, as the native contract requires.
  useNow(15_000);
  // A new native fix can arrive between ticks, so compare its timestamp with this render.
  const now = Date.now();
  const { snapshot, busy, error } = state;
  const starting = busy === 'start' && snapshot.mode !== 'transit';
  const model = transitFollowModel(starting ? { ...snapshot, transit: undefined, instruction: undefined } : snapshot, state.transitPlan, now);
  const plan = sessionPlan(snapshot, state.transitPlan);
  const terminal = model.stage === 'arrived' || model.stage === 'ended';
  const manual = !terminal && snapshot.manualTransit;
  const finalWalk = model.stage === 'final-walk';
  const replanLocation = navigationLocationForReplan(snapshot, now);
  const walking = model.stage === 'access-walk' || model.stage === 'transfer' || model.stage === 'final-walk';
  const followPosition = walking && model.livePosition;
  const indices = snapshot.transit?.sourceLegIndices ?? (snapshot.transit ? [snapshot.transit.legIndex] : []);
  const hasLeg = !!transitTarget(snapshot, plan) || model.stage !== 'waiting' && indices.some(index => {
    const leg = plan?.legs[index];
    return !!(leg?.geometry.length || leg?.fromStop?.coordinate || leg?.toStop?.coordinate);
  });
  const voice = voiceControl(snapshot, !!busy);
  const live = follow.leg && model.boarding?.leg === follow.leg
    ? liveBoarding({ leg: follow.leg, rows: follow.board.board?.rows ?? null, boardAvailable: !!follow.stop, loading: follow.board.arrivalsLoading || follow.board.schedules.phase === 'preparing', error: follow.board.arrivalsError, now })
    : null;
  const disruption = live?.tone === 'disruption' ? live.status : undefined;
  // Keep the current alighting stop in view when the *next* vehicle is cancelled.
  const checkBoarding = disruption && model.boarding?.role === 'next';
  const headline = checkBoarding ? [model.boarding?.line && `Linea ${model.boarding.line}`, model.boarding?.stopName].filter(Boolean).join(' · ')
    : arrived ? destination ?? 'Viaggio completato' : finalWalk && destination ? destination : followHeadline(model);
  const spoken = checkBoarding ? `${headline}. ${disruption}` : arrived ? headline
    : finalWalk && destination ? `${destination}. ${model.instruction}` : model.instruction;
  const warning = disruption ?? (model.warning && live?.live
    ? 'L’orario del piano è passato. Verifica la nuova previsione GTT per questa corsa.' : model.warning);
  const replanLabel = replanLocation ? 'Termina e ricalcola da qui' : 'Termina e scegli la partenza';
  const showReplan = !starting && !warning && (snapshot.problem === 'transit-replan-needed' ||
    (!terminal && (model.stale || !!model.boarding)));
  return <View pointerEvents="box-none" className="flex-1">
    <View testID="transit-follow-instruction" onLayout={event => { header.current = event.nativeEvent.layout.height; report(); }} style={{ height: layout.header, marginRight: layout.side, backgroundColor: colors.chrome, ...hairlines.bottom }} className="gap-1 px-4 py-2">
      <View className="flex-row items-center gap-2">
        {starting ? <ActivityIndicator color={colors.textPrimary} /> : null}
        <Display accessibilityRole="header" accessibilityLiveRegion="polite" size={24} maxFontSizeMultiplier={1.35} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} className="flex-1 text-primary">{checkBoarding ? 'Verifica la corsa' : model.title}</Display>
        {model.progress && !layout.progressInSheet ? <Num className="text-sm text-secondary">{model.progress}</Num> : null}
      </View>
      <View>
        <Text accessibilityLabel={spoken} maxFontSizeMultiplier={1.35} numberOfLines={manual ? 1 : 2} className="text-base leading-6 text-primary">{headline}</Text>
        {manual ? <Text maxFontSizeMultiplier={1.35} numberOfLines={1} className="text-sm leading-5 text-secondary">Manuale · solo in app, senza GPS né voce</Text> : null}
      </View>
    </View>
    <View pointerEvents="box-none" style={{ marginRight: layout.side }} className="flex-1">
      <View style={{ position: 'absolute', right: 12, top: 8 }} className="flex-row gap-2">
        {voice.visible ? <IconButton floating icon={voice.icon} label={voice.label} active={voice.muted} disabled={!voice.enabled} onPress={onMute} /> : null}
        {arrived && snapshot.destination && !following ? <IconButton floating icon="locate-outline" label="Mostra la destinazione sulla mappa" onPress={onRecenter} /> : null}
        {!terminal && (followPosition || hasLeg) ? <IconButton floating icon={followPosition ? 'locate-outline' : 'map-outline'}
          label={followPosition ? 'Ricentra sulla mia posizione' : model.stage === 'waiting' ? 'Mostra la fermata sulla mappa' : 'Mostra la tratta sulla mappa'} active={following} onPress={onRecenter} /> : null}
      </View>
    </View>
    <View testID="transit-follow-sheet" onLayout={event => { sheet.current = event.nativeEvent.layout.height; report(); }}
      style={[layout.side ? { position: 'absolute', top: 0, bottom: 0, right: 0, width: layout.side } : { height: layout.bottom }, hairlines.top]}
      className={layout.side ? 'bg-surface' : 'rounded-t-3xl bg-surface'}>
      <ScrollView key={`${snapshot.sessionId}:${snapshot.transit?.legIndex}:${model.stage}`} className="flex-1" contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: 12, gap: 12 }}>
        {model.alighting ? <View className="gap-0.5">
          <Text className="text-sm font-semibold text-secondary">Fermata di discesa</Text>
          <Text className="text-lg font-semibold leading-6 text-primary">{model.alighting.stopName ?? 'Fermata non indicata'}</Text>
          {model.alighting.arrivalAt ? <Text className="text-sm text-secondary">Arrivo alle <Num className="text-sm text-secondary">{journeyTime(model.alighting.arrivalAt)}</Num> · {model.alighting.provenance ?? 'dal piano MATO'}</Text> : null}
        </View> : null}
        {warning ? <Notice tone={live?.live ? 'caution' : 'danger'}
          title={disruption && model.boarding?.role === 'connection' ? 'Coincidenza' : undefined}
          action={busy ? undefined : replanLabel} onAction={onReplan} text={warning} /> : null}
        {error ? <Notice tone="danger" text={error} /> : null}
        {model.walk ? <View className="gap-0.5">
          <Text className="text-base font-semibold leading-6 text-primary">A piedi · <Num className="text-base text-primary">{model.walk.detail}</Num></Text>
          <Text className="text-sm leading-5 text-caution">{model.walk.trace}. Segui la segnaletica sul posto. Nessuna indicazione di svolta.</Text>
        </View> : null}
        {model.boarding ? <BoardingCard model={model} live={live} stop={follow.stop} now={now} /> : null}
        {model.progress && layout.progressInSheet ? <Num className="text-sm text-secondary">{model.progress}</Num> : null}
        {snapshot.transit?.canUndo && !terminal ? <View className="self-start">
          <Button icon="arrow-undo-outline" variant="quiet" disabled={!!busy} onPress={() => onConfirm('undo')}>Annulla ultimo passaggio</Button>
        </View> : null}
        {!checkBoarding && !model.walk && (headline !== model.instruction || model.instruction.length > (manual ? 30 : 60)) && !terminal && snapshot.transit
          ? <Text className="text-base leading-6 text-primary">{model.instruction}</Text> : null}
        {model.proximity && !manual ? <Text testID="transit-follow-proximity" className="text-sm leading-5 text-secondary">{model.proximity}</Text> : null}
        {snapshot.transit ? <Text className={`text-sm leading-5 ${model.stale ? 'text-caution' : 'text-secondary'}`}>{model.age}{model.stale ? ' · da aggiornare' : ''}</Text> : null}
        {showReplan ? <View className="self-start"><Button variant="secondary" icon="refresh-outline" disabled={!!busy} onPress={onReplan}>{replanLabel}</Button></View> : null}
        {!terminal && snapshot.sessionId && !snapshot.manualTransit && !snapshot.notificationGranted ? <Notice text="Notifiche disattivate: interrompi il viaggio da qui." action="Apri impostazioni" onAction={() => { void Linking.openSettings(); }} /> : null}
        {arrived ? <Text className="text-base leading-6 text-primary">Verifica l’ingresso sul posto.</Text> : null}
        {plan && !terminal ? <View>
          <Text accessibilityRole="header" className="pb-2 text-base font-semibold text-primary">Il tuo viaggio</Text>
          <JourneyTimeline plan={plan} now={now} stale={model.stale} destination={destination} currentKey={currentStepKey(snapshot, plan)} />
        </View> : null}
        {live && follow.board.board?.attributions.map(attribution => <Text key={attribution}
          accessibilityRole="link" className="min-h-12 py-2 text-sm leading-5 text-secondary underline"
          onPress={() => { void openLink(GTT_URL); }}>{attribution}</Text>)}
        <Text className="text-sm leading-5 text-secondary">{arrived ? 'Percorso MATO / 5T' : 'MATO / 5T · conferma ogni passaggio. Le corse non sono monitorate automaticamente.'}</Text>
      </ScrollView>
      <View style={[{ minHeight: FOLLOW_ACTIONS_HEIGHT }, hairlines.top]} className="flex-row items-center gap-2 px-4 py-3">
        {terminal ? <>
          {model.stage === 'ended' && snapshot.canRetry ? <View className="min-w-0 flex-1"><Button icon={layout.compactActions ? undefined : 'play-outline'} loading={busy === 'retry'} disabled={!!busy} onPress={onRetry}>{snapshot.status === 'interrupted' ? 'Riprendi' : 'Riprova'}</Button></View> : null}
          <View className="min-w-0 flex-1"><Button variant={model.stage === 'ended' && snapshot.canRetry ? 'secondary' : 'primary'} icon={layout.compactActions ? undefined : 'close-outline'} loading={busy === 'stop'} onPress={onStop}>Chiudi</Button></View>
        </> : <>
          <View className="min-w-0 flex-1">
            {model.action ? <Button icon={layout.compactActions ? undefined : model.action.confirm === 'board' ? 'enter-outline' : model.action.confirm === 'alight' ? 'exit-outline' : 'checkmark-outline'} loading={busy === 'confirm'} disabled={!!busy}
              accessibilityHint="Conferma il passaggio: la posizione non lo rileva da sola" onPress={() => onConfirm(model.action!.confirm)}>{model.action.label}</Button>
              : <Button disabled onPress={() => undefined}>{starting ? 'Avvio…' : 'In attesa'}</Button>}
          </View>
          <Button variant="secondary" icon={layout.compactActions ? undefined : 'stop-circle-outline'} loading={busy === 'stop'} onPress={onStop}>Stop</Button>
        </>}
      </View>
    </View>
  </View>;
}

function BoardingCard({ model, live, stop, now }: { model: ReturnType<typeof transitFollowModel>; live: LiveBoarding | null; stop: Stop | null; now: number }) {
  const boarding = model.boarding!;
  const mode = boarding.leg ? transitModeFromLeg(boarding.leg.mode) : boarding.line ? transitModeFromLineName(boarding.line) : undefined;
  const countdown = live?.live ? /^(\d+) min$/.exec(live.timeText ?? '')?.[1] : undefined;
  const planned = boarding.departureAt != null ? journeyTime(boarding.departureAt) : undefined;
  const arrival = live?.event === 'arrival';
  const day = live?.state === 'matched' ? live.day : departureDay(boarding.departureAt, now);
  const title = arrival ? 'Arrivo alla fermata' : 'Partenza scelta';
  const comparePlan = live?.state === 'matched' && live.tone !== 'disruption' && (arrival || (!live.live && boarding.leg?.timingStatus === 'prediction'));
  return <View testID="transit-follow-boarding" className="gap-2">
    <Text className="text-sm font-semibold text-secondary">{boarding.role === 'connection' ? arrival ? 'Coincidenza · arrivo alla fermata' : 'Coincidenza' : title}{day ? ` · ${day}` : ''}</Text>
    {boarding.changeTime && !model.warning && live?.tone !== 'disruption'
      ? <Text className="text-sm leading-5 text-primary">Nel piano · {boarding.changeTime}</Text> : null}
    <View className="flex-row items-start gap-3">
      <View className="min-w-0 flex-1 gap-1.5">
        <View className="flex-row flex-wrap items-center gap-2">
          {boarding.line ? <TransitLineBadge line={boarding.line} mode={mode} size="lg" /> : null}
          <Text className="min-w-0 shrink text-base font-medium leading-5 text-primary">{boarding.headsign ? `Direzione ${boarding.headsign}` : 'Direzione non fornita'}</Text>
        </View>
        {boarding.stopName ? <Text className="text-base leading-6 text-primary">{boarding.stopName}
          {boarding.stopCode ? <Text className="text-sm text-secondary"> · fermata <Num className="text-sm text-secondary">{boarding.stopCode}</Num></Text> : null}
          {boarding.platform ? <Text className="text-sm text-secondary"> · banchina <Num className="text-sm text-secondary">{boarding.platform}</Num></Text> : null}
        </Text> : null}
      </View>
      <View className="min-w-16 items-end">
        {countdown != null ? <View className="flex-row items-baseline gap-1"><Display size={34} className="text-live">{countdown}</Display><Num className="text-sm text-live">min</Num></View>
          : live?.state === 'matched' && live.timeText ? <Num className={`text-2xl ${LIVE_TONE[live.tone]}`}>{live.timeText}</Num>
            : planned ? <Num className="text-2xl text-primary">{planned}</Num> : null}
      </View>
    </View>
    {boarding.platformHint ? <Text className="text-sm leading-5 text-caution">{boarding.platformHint}</Text> : null}
    {planned && live?.state !== 'matched' ? <Text className="text-sm leading-5 text-secondary">{boarding.provenance ?? 'Orario dal piano MATO'}</Text> : null}
    {live ? <View accessibilityLiveRegion="polite" className="gap-0.5">
      {live.status && live.tone !== 'disruption' ? <Text className={`text-sm font-semibold ${LIVE_TONE[live.tone]}`}>{live.status}</Text> : null}
      <Text className="text-sm leading-5 text-secondary">{live.provenance}{live.sourceUpdatedAt != null ? ` · dati delle ${journeyTime(live.sourceUpdatedAt)}` : ''}{live.state === 'matched' && stop && !boarding.stopCode ? <> · fermata <Num className="text-sm text-secondary">{stop.code}</Num></> : null}</Text>
      {live.note ? <Text className="text-sm leading-5 text-secondary">{live.note}</Text> : null}
      {live.sameLine?.length ? <View className="gap-0.5 pt-1">
        <Text className="text-sm font-semibold text-secondary">Altri passaggi della linea {boarding.line} a questa fermata</Text>
        {live.sameLine.map(item => <Text key={item.id} className="text-sm leading-5 text-secondary"><Num className={`text-sm ${item.live ? 'text-live' : 'text-secondary'}`}>{item.time}</Num>{item.headsign ? ` · ${item.headsign}` : ' · Direzione non indicata'} · {item.provenance}</Text>)}
      </View> : null}
      {comparePlan && planned ? <Text className="text-sm leading-5 text-secondary">Partenza nel piano · <Num className="text-sm text-secondary">{planned}</Num> · {boarding.provenance ?? 'Stato non disponibile'}</Text> : null}
    </View> : planned ? <Text className="text-sm leading-5 text-secondary">Partenze dal vivo non disponibili</Text> : null}
  </View>;
}
