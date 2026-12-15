import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Modal, ScrollView, useWindowDimensions, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useThemeColors } from '../../theme';
import { navigationPresentation } from '../../domain/navigation';
import { Button, Display, Icon, IconButton, Notice, Num, Text, useHairlines } from '../../ui';
import { PressableSurface } from '../../ui/PressableSurface';
import { journeyDuration } from '../planner/journey-presentation';
import type { CameraIntent } from './guidance-camera';
import { bannerDistance, maneuverGlyph, maneuverLines, thenManeuver, walkingDepartureHint } from './maneuver-presentation';
import { ManeuverGlyphImage } from './ManeuverGlyphImage';
import { bannerMetrics, roadGuidanceLayout, type BannerMetrics } from './guidance-layout';
import { BannerReserveProbe } from './BannerReserveProbe';
import type { NavigationState } from './navigation-controller';

const distance = (meters: number) => meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1).replace('.', ',')} km`;
const clock = (value: number) => new Date(value).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });

async function openLocationSettings(device: boolean) {
  try {
    if (device) await Linking.sendIntent('android.settings.LOCATION_SOURCE_SETTINGS');
    else await Linking.openSettings();
  } catch {
    Alert.alert('Impostazioni non disponibili', device
      ? 'Attiva la posizione nelle impostazioni di Android.'
      : 'Consenti la posizione precisa nelle impostazioni dell’app.');
  }
}

/**
 * Road guidance: a flush maneuver banner on top, the map, and a compact bottom strip (arrival,
 * remaining time/distance, voice, overview, Interrompi). Status lives in a reserved row, so position
 * quality, rerouting and pauses never move the banner, the strip or the camera's anchor.
 */
export function NavigationPanel({ snapshot, destination, busy, error, intent, northUp, onToggleNorthUp, onRecenter, onOverview, onChromeLayout, onStop, onRetry, onMute }: NavigationState & {
  destination?: string;
  following: boolean; intent: CameraIntent; onRecenter: () => void; onOverview: () => void;
  /** Map orientation while following: north at the top, or the direction of travel. */
  northUp: boolean; onToggleNorthUp: () => void;
  /** Heights of the banner and the bottom strip, so the camera anchors the puck between them. */
  onChromeLayout: (top: number, bottom: number, right?: number) => void;
  onStop: () => void; onRetry: () => void; onMute: () => void;
}) {
  const colors = useThemeColors();
  const hairlines = useHairlines();
  const { width, height, fontScale } = useWindowDimensions();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [, tick] = useState(0);
  const banner = useRef(0);
  const strip = useRef(0);
  const [stripHeight, setStripHeight] = useState(0);
  const [bannerHeight, setBannerHeight] = useState(0);
  const waiting = busy === 'start' || snapshot.status === 'waiting-for-fix' || snapshot.status === 'routing' || snapshot.status === 'rerouting';
  const now = Date.now();
  const text = navigationPresentation(snapshot, now, null, busy === 'start');
  const { terminal, guiding, paused, searching } = text;
  const routeFailure = snapshot.status === 'error' && snapshot.canRetry;
  const instruction = snapshot.status === 'arrived' && (snapshot.destinationDistanceMeters ?? 0) <= 30
    ? destination ?? 'Verifica l’ingresso sul posto.'
    : routeFailure && destination ? `Destinazione · ${destination}` : text.instruction;
  const remainingSeconds = guiding ? snapshot.durationRemainingSeconds : undefined;
  const remainingDistance = guiding ? snapshot.distanceRemainingMeters : undefined;
  // Only a current fix advances the estimate. A paused position does not carry an ETA.
  // Date the estimate by the device clock: GNSS sample time can run seconds apart from it.
  const fixAt = snapshot.location ? snapshot.location.receivedAt ?? snapshot.location.timestamp : undefined;
  const arrival = remainingSeconds != null && fixAt != null ? clock(fixAt + remainingSeconds * 1000) : null;
  useEffect(() => {
    if (!searching) return;
    const timer = setInterval(() => tick(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [searching]);
  const source = snapshot.route?.source ?? 'FOSSGIS / OpenStreetMap';
  const insets = useSafeAreaInsets();
  const { side, stacked, compact, maxScale, compactActions } = roadGuidanceLayout(width, height - insets.top - insets.bottom, fontScale);
  const report = () => onChromeLayout(banner.current, side ? 0 : strip.current, side);

  // Only current directions belong on the map. Details pair the previous turn
  // with the last fix time, without displacing the reason for a pause.
  const maneuver = snapshot.upcomingManeuver;
  const showManeuver = !searching && guiding && !!(maneuver ?? snapshot.instruction);
  const glyph = maneuverGlyph(maneuver);
  const shortActions = width - side < 460 * Math.min(maxScale, fontScale);
  const lines = maneuverLines(maneuver, snapshot.instruction, shortActions);
  const meters = guiding && snapshot.distanceToManeuverMeters != null ? bannerDistance(snapshot.distanceToManeuverMeters) : null;
  const then = showManeuver ? thenManeuver(snapshot) : null;
  const departure = showManeuver && !then ? walkingDepartureHint(snapshot, now) : null;
  const problem = snapshot.problem ? text.quality : null;
  const disabled = snapshot.problem === 'location-disabled';
  const permission = snapshot.problem === 'location-permission';
  const positioning = (paused || searching) && (!snapshot.problem || snapshot.problem.startsWith('location-'));
  const pauseMessage = disabled ? 'Posizione disattivata' : permission ? 'Serve la posizione precisa'
    : snapshot.problem === 'location-inaccurate' ? 'Segnale poco preciso'
      : searching && snapshot.startTimedOut ? 'Cerca un punto all’aperto' : 'Attendo la posizione';
  const showReason = positioning && (paused || !!snapshot.problem);
  const settings = showReason && (disabled || permission);
  const status = paused || settings ? null : searching ? text.signal : text.precision;
  const statusTone = !searching && text.precision ? 'text-caution' : 'text-secondary';
  const nextLines = then && maneuverLines(then, then.instruction, shortActions);
  const thenText = nextLines?.secondary ?? nextLines?.primary;
  const header = paused ? 'Guida in pausa' : text.header;
  const bannerInstruction = showReason || paused ? pauseMessage : instruction;
  const bannerLabel = (showManeuver ? `${meters ? `Tra ${meters.label}, ` : ''}${maneuver?.instruction ?? snapshot.instruction ?? ''}`
    : `${header}. ${showReason && problem ? problem : bannerInstruction}`)
    + (then ? `. Poi ${then.instruction}` : departure ? `. ${departure}` : '') + (status && !searching ? `. ${status}` : '');
  const inspectRoute = !terminal || (routeFailure && !!snapshot.route);
  const showDestination = !!snapshot.destination && (snapshot.status === 'arrived' || (routeFailure && !snapshot.route));
  const recenterLabel = showDestination ? 'Mostra la destinazione sulla mappa'
    : paused || terminal ? 'Ricentra sull’ultima posizione' : 'Ricentra sulla mia posizione';
  const voice = snapshot.voice === 'ready' ? { icon: 'volume-high-outline' as const, label: 'Voce attiva. Disattiva la voce' }
    : snapshot.voice === 'muted' ? { icon: 'volume-mute-outline' as const, label: 'Voce disattivata. Attiva la voce' }
      : snapshot.voice === 'initializing' ? { icon: 'volume-low-outline' as const, label: 'Preparazione della voce' }
        : { icon: 'volume-off-outline' as const, label: 'Voce non disponibile. Apri i dettagli della guida' };
  // Formula reserves until the probe measures the real (non-linearly scaled) text heights.
  const [measured, setMeasured] = useState<{ scale: number; rows: Omit<BannerMetrics, 'glyph'> } | null>(null);
  const scale = Math.min(maxScale, fontScale);
  const metrics = measured && measured.scale === scale ? { ...bannerMetrics(scale), ...measured.rows } : bannerMetrics(scale);
  const glyphSize = metrics.glyph;
  const firstRow = metrics.firstRow;

  const summary = (
  <PressableSurface surfaceStyle={stacked ? { borderRadius: 16 } : { flex: 1, borderRadius: 16 }} rippleColor={`${colors.textPrimary}1F`} contentClassName="min-h-12 justify-center px-2 py-1"
    accessibilityRole="button" accessibilityHint="Apre i dettagli della navigazione"
    accessibilityLabel={`${arrival ? `Arrivo stimato alle ${arrival}, senza traffico` : paused ? 'Stima sospesa senza una posizione aggiornata' : 'Dettagli della guida'}${remainingDistance != null ? `, mancano ${remainingSeconds != null ? journeyDuration(remainingSeconds) + ' e ' : ''}${distance(remainingDistance)}` : ''}`}
    onPress={() => setDetailsOpen(true)}>
    {/* Remaining time leads (it changes least and answers "how long"), then distance and the
        clock time of arrival; the estimate is always labelled as one without traffic. */}
    {arrival && remainingSeconds != null ? <>
      <Display testID="navigation-remaining" maxFontSizeMultiplier={maxScale} size={26} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} className="text-primary">{journeyDuration(remainingSeconds)}</Display>
      <Num maxFontSizeMultiplier={maxScale} numberOfLines={stacked ? undefined : 1} adjustsFontSizeToFit={!stacked} minimumFontScale={0.85} className="text-sm text-secondary">
        {remainingDistance != null ? `${distance(remainingDistance)} · ` : ''}<Num testID="navigation-arrival" maxFontSizeMultiplier={maxScale} className="text-sm font-semibold text-primary">{arrival}</Num> arrivo
      </Num>
      <Text maxFontSizeMultiplier={maxScale} numberOfLines={1} className="text-xs leading-4 text-secondary">stima senza traffico</Text>
    </> : <>
      <View className="flex-row items-center gap-1">
        <Icon name="information-circle-outline" color={colors.textPrimary} size={20} />
        <Text maxFontSizeMultiplier={maxScale} className="shrink text-base font-semibold leading-7 text-primary">{paused ? 'Stima sospesa' : snapshot.status === 'arrived' ? 'Guida terminata' : 'Dettagli'}</Text>
      </View>
      {remainingDistance != null
        ? <Num maxFontSizeMultiplier={maxScale} numberOfLines={stacked ? undefined : 1} className="text-sm text-secondary">{remainingSeconds != null ? `${journeyDuration(remainingSeconds)} · ` : ''}{distance(remainingDistance)}</Num>
        : null}
    </>}
  </PressableSurface>
  );
  const controls = <>
  {!terminal && snapshot.sessionId ? <IconButton icon={voice.icon} label={voice.label} active={snapshot.voice === 'muted'}
    disabled={!!busy || snapshot.voice === 'initializing'} onPress={snapshot.voice === 'unavailable' ? () => setDetailsOpen(true) : onMute} /> : null}
  {inspectRoute ? <IconButton icon="map-outline" label={terminal ? 'Panoramica dell’ultimo percorso' : 'Panoramica del percorso'} active={intent === 'overview'} disabled={!snapshot.route} onPress={onOverview} /> : null}
  <View className="shrink"><Button loading={busy === 'stop'} accessibilityLabel={terminal ? 'Chiudi navigazione' : 'Interrompi navigazione'}
    onPress={onStop}>{terminal ? 'Chiudi' : compactActions ? 'Stop' : 'Interrompi'}</Button></View>
  </>;

  return <View pointerEvents="box-none" className="flex-1">
    <View testID="navigation-instruction" accessible accessibilityRole="header" accessibilityLabel={bannerLabel}
      onLayout={event => { banner.current = event.nativeEvent.layout.height; setBannerHeight(banner.current); report(); }}
      style={{ backgroundColor: colors.chrome, ...hairlines.bottom, ...(side ? { position: 'absolute', top: 0, left: 0, right: side } : {}) }} className="px-4 pb-2 pt-3">
      <BannerReserveProbe key={scale} maxScale={maxScale} onMeasure={rows => setMeasured(current => current && current.scale === scale
        && current.rows.firstRow === rows.firstRow && current.rows.lines === rows.lines && current.rows.thenRow === rows.thenRow ? current : { scale, rows })} />
      {/* Every row has a fixed height for the font scale (guidance-layout.ts): no instruction,
          status or pause changes the banner height, so the camera anchor never moves. */}
      <View className="flex-row items-start gap-3">
        <View style={{ minWidth: glyphSize, minHeight: glyphSize }} className="items-center justify-center pt-1">
          {paused ? <Icon name="pause-circle-outline" size={glyphSize} color={colors.textPrimary} />
            : showManeuver ? <ManeuverGlyphImage glyph={glyph} size={glyphSize} color={colors.textPrimary} />
            : snapshot.status === 'navigating' && (snapshot.walkingAway || snapshot.projectionUncertain) ? <Icon name="alert-circle-outline" size={glyphSize} color={colors.caution} />
            : waiting ? <ActivityIndicator color={colors.textPrimary} />
              : <Icon name={snapshot.status === 'arrived' ? 'flag-outline' : 'navigate-outline'} size={30} color={colors.textPrimary} />}
        </View>
        <View className="min-w-0 flex-1">
          {showManeuver ? <>
            <View style={{ height: firstRow }} className="flex-row items-baseline gap-1 overflow-hidden">
              {meters ? <><Display maxFontSizeMultiplier={maxScale} size={42} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} className="shrink text-primary">{meters.value}</Display>
                <Text maxFontSizeMultiplier={maxScale} className="text-xl font-semibold text-secondary">{meters.unit}</Text></> : null}
            </View>
            {/* Street on two lines, or one street line and the action. */}
            <View style={{ height: metrics.lines }} className="overflow-hidden">
              <Text maxFontSizeMultiplier={maxScale} accessibilityLiveRegion="polite" numberOfLines={lines.secondary ? 1 : 2} className="text-xl font-semibold leading-7 text-primary">{lines.primary}</Text>
              {lines.secondary ? <Text maxFontSizeMultiplier={maxScale} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} className="text-base leading-6 text-secondary">{lines.secondary}</Text> : null}
            </View>
          </> : <>
            <View style={{ height: firstRow }} className="justify-end overflow-hidden"><Display maxFontSizeMultiplier={maxScale} size={compactActions ? 22 : 26} accessibilityLiveRegion="polite" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} className={paused ? 'text-caution' : 'text-primary'}>{header}</Display></View>
            <View style={{ height: metrics.lines }} className="overflow-hidden">
              <Text maxFontSizeMultiplier={maxScale} numberOfLines={2} accessibilityLiveRegion={showReason ? 'polite' : 'none'} className="text-lg font-semibold leading-6 text-primary">{bannerInstruction}</Text>
            </View>
          </>}
        </View>
      </View>
    </View>

    {/* Below the banner, over the map: a tab joined to the banner with the close following turn (or
        the walking departure direction), then the status pill (reduced precision, rerouting, paused,
        search signal). Neither reserves banner space, so the banner has no empty band and its height,
        the camera anchor and the puck never move when they appear. The right edge stays free for the
        map attribution and the orientation control. */}
    {(then || departure) && !compact || status ? <View pointerEvents="none" style={{ position: 'absolute', top: bannerHeight, left: 0, right: side + 64 }} className="items-start gap-2">
      {then && !compact ? <View testID="navigation-then" style={{ backgroundColor: colors.chrome, borderBottomRightRadius: 16, ...hairlines.bottom }}
        className="max-w-full flex-row items-center gap-2 py-1.5 pl-4 pr-4">
        <Text maxFontSizeMultiplier={maxScale} className="text-sm font-semibold text-secondary">Poi</Text>
        <ManeuverGlyphImage glyph={maneuverGlyph(then)} size={24} color={colors.textPrimary} />
        <Text maxFontSizeMultiplier={maxScale} numberOfLines={1} className="shrink text-base font-semibold text-primary">{thenText}</Text>
      </View> : departure && !compact ? <View style={{ backgroundColor: colors.chrome, borderBottomRightRadius: 16, ...hairlines.bottom }} className="max-w-full py-1.5 pl-4 pr-4">
        <Text maxFontSizeMultiplier={maxScale} numberOfLines={1} className="text-sm font-semibold text-secondary">{departure}</Text>
      </View> : null}
      {status ? <View style={[hairlines.floating, { borderRadius: 16 }]} className="ml-3 px-3 py-1.5">
        <Num testID="navigation-status" accessibilityLiveRegion={searching ? 'none' : 'polite'} maxFontSizeMultiplier={maxScale} numberOfLines={2} className={`text-sm font-semibold ${statusTone}`}>{status}</Num>
      </View> : null}
    </View> : null}

    {/* Orientation below the map attribution (top right of the map): direction of travel or north up. */}
    {!terminal && snapshot.route ? <View pointerEvents="box-none" style={{ position: 'absolute', top: bannerHeight + 64, right: side + 8 }}>
      <IconButton floating icon={northUp ? 'compass-outline' : 'navigate-circle-outline'}
        label={northUp ? 'Mappa con il nord in alto. Orienta nella direzione di marcia' : 'Mappa orientata nella direzione di marcia. Metti il nord in alto'}
        onPress={onToggleNorthUp} />
    </View> : null}

    <View pointerEvents="box-none" className="flex-1" />

    <View testID="navigation-sheet" onLayout={event => { strip.current = event.nativeEvent.layout.height; setStripHeight(strip.current); report(); }}
      style={[hairlines.top, side ? { position: 'absolute', right: 0, top: 0, bottom: 0, width: side } : null]} className="bg-surface px-3 pb-2 pt-2">
      {/* One row when the summary has room; otherwise the summary takes its own row above the
          controls (guidance-layout.ts), so labels and numbers are never truncated. */}
      {stacked ? <>{summary}<View className="flex-row items-center justify-end gap-1">{controls}</View></>
        : <View className="flex-row items-center gap-1">{summary}{controls}</View>}
    </View>

    {/* Above the strip, over the map: a problem or Ricentra never changes the strip height, so the
        camera's anchor (and the puck) never jump. It lives in the screen container: Android delivers
        no touches to children drawn outside their parent's bounds. */}
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: side, bottom: side ? 0 : stripHeight }} className="gap-2 pb-2">
      {intent !== 'follow' && ((snapshot.location && inspectRoute) || showDestination) ? <View pointerEvents="box-none" className="items-center">
        <PressableSurface testID="navigation-recenter" surfaceStyle={[hairlines.floating, { borderRadius: 24 }]} rippleColor={`${colors.textPrimary}1F`}
          contentClassName="min-h-12 flex-row items-center gap-2 px-5" accessibilityRole="button" accessibilityLabel={recenterLabel} onPress={onRecenter}>
          <Icon name="navigate-outline" color={colors.textPrimary} /><Text className="text-base font-semibold text-primary">Ricentra</Text>
        </PressableSurface>
      </View> : null}
      {showReason && !error ? (settings || text.retryLabel) && <View className="items-center" pointerEvents="box-none">
        {settings ? <Button compact={compactActions} icon="settings-outline" accessibilityLabel={disabled ? 'Apri impostazioni posizione' : 'Apri impostazioni app'}
          onPress={() => { void openLocationSettings(disabled); }}>Impostazioni</Button>
          : <Button compact={compactActions} loading={busy === 'retry'} disabled={!!busy} onPress={onRetry}>{text.retryLabel}</Button>}
      </View> : problem || error || text.retryLabel ? <View style={[hairlines.floating, { borderRadius: 16 }]} className="mx-3 flex-row items-center gap-3 px-3 py-2">
        <Text testID="navigation-quality" maxFontSizeMultiplier={maxScale} accessibilityLiveRegion="polite" numberOfLines={3} className="min-w-0 flex-1 text-sm leading-5 text-primary">{error ?? problem ?? text.quality}</Text>
        {text.retryLabel ? <Button variant={compactActions ? 'quiet' : 'secondary'} icon={compactActions ? undefined : 'refresh-outline'} loading={busy === 'retry'} disabled={!!busy} onPress={onRetry}>{text.retryLabel}</Button> : null}
      </View> : null}
    </View>
    <Modal visible={detailsOpen} transparent animationType="slide" onRequestClose={() => setDetailsOpen(false)}>
      <View style={{ backgroundColor: 'rgba(0,0,0,0.45)' }} className="flex-1 justify-end">
        <SafeAreaView edges={['bottom']} accessibilityViewIsModal className="max-h-[80%] rounded-t-3xl bg-surface">
          <View style={hairlines.bottom} className="flex-row items-center justify-between px-4 py-2">
            <Text accessibilityRole="header" className="mr-2 flex-1 text-lg font-semibold text-primary">Dettagli navigazione</Text>
            <IconButton icon="close-outline" label="Chiudi dettagli" onPress={() => setDetailsOpen(false)} />
          </View>
          <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }}>
            {destination ? <Text className="text-base font-semibold leading-6 text-primary">Destinazione · {destination}</Text> : null}
            {text.precision ? <Num testID="navigation-reduced-precision" className="text-sm font-semibold leading-5 text-caution">{text.precision}</Num> : null}
            {text.signal ? <Num testID="navigation-signal" className="text-sm font-semibold leading-5 text-primary">{text.signal}</Num> : null}
            {snapshot.projectionUncertain && !paused ? <Notice tone="caution" text={`${text.header}. ${text.instruction}`} /> : null}
            {departure ? <Text className="text-base font-semibold leading-6 text-primary">{departure}</Text> : null}
            {(showManeuver || (paused && !snapshot.projectionUncertain)) && snapshot.instruction ? <Text className="text-base font-semibold leading-6 text-primary">{paused ? 'Ultima indicazione · ' : ''}{snapshot.instruction}</Text> : null}
            {guiding && snapshot.nextInstruction ? <Text className="text-sm leading-5 text-secondary">Poi: {snapshot.nextInstruction}</Text> : null}
            {snapshot.location ? <Text className="text-sm leading-5 text-secondary">Ultima posizione accettata: <Num className="text-sm text-secondary">{clock(snapshot.location.timestamp)} · ±{distance(snapshot.location.accuracyMeters)}</Num></Text> : null}
            {terminal && inspectRoute ? <Text className="text-sm leading-5 text-caution">Ultimo percorso disponibile. Indicazioni sospese.</Text> : null}
            {(problem || error) ? <Notice tone="caution" text={error ?? problem ?? ''} /> : null}
            {snapshot.status === 'arrived' ? <Text className="text-base leading-6 text-primary">Guida terminata. Verifica l’ingresso sul posto.</Text> : null}
            {snapshot.status === 'arrived' && snapshot.destinationDistanceMeters != null && snapshot.destinationDistanceMeters > 30 ? <Text className="text-sm leading-5 text-secondary">La destinazione dista ancora {distance(snapshot.destinationDistanceMeters)} in linea d’aria.</Text> : null}
            {!terminal && snapshot.sessionId && !snapshot.notificationGranted ? <Notice text="Notifiche disattivate: nessun controllo nella barra delle notifiche. Interrompi la guida da qui." action="Apri impostazioni" onAction={() => { void Linking.openSettings(); }} /> : null}
            {snapshot.problem === 'location-permission' ? <Button variant="secondary" onPress={() => { void Linking.openSettings(); }}>Apri impostazioni</Button> : null}
            {!terminal && snapshot.sessionId ? <>
              <Text testID="navigation-voice" className="text-sm leading-5 text-secondary">{snapshot.voice === 'ready' ? 'Voce italiana disponibile sul dispositivo.' : snapshot.voice === 'muted' ? 'Voce disattivata.' : snapshot.voice === 'initializing' ? 'Preparazione della voce…' : 'Solo indicazioni visive: installa una voce italiana offline per la guida vocale.'}</Text>
              {(snapshot.voice === 'ready' || snapshot.voice === 'muted') ? <Button variant="secondary" icon={snapshot.voice === 'muted' ? 'volume-high-outline' : 'volume-mute-outline'} disabled={!!busy} onPress={onMute}>{snapshot.voice === 'muted' ? 'Attiva voce' : 'Disattiva voce'}</Button> : null}
            </> : null}
            <Text className="text-sm leading-5 text-secondary">{source}. Orario di arrivo stimato senza traffico in tempo reale. {snapshot.route ? `Percorso consultato alle ${clock(snapshot.route.fetchedAt)}.` : ''}</Text>
            <Text className="text-sm leading-5 text-secondary">La guida può continuare con lo schermo spento finché Android mantiene la sessione attiva.</Text>
          </ScrollView>
          <View className="px-4 pb-3 pt-2"><Button variant="secondary" icon={terminal ? 'close-outline' : 'stop-circle-outline'} loading={busy === 'stop'} onPress={onStop}>{terminal ? 'Chiudi navigazione' : 'Interrompi navigazione'}</Button></View>
        </SafeAreaView>
      </View>
    </Modal>
  </View>;
}
