import { View } from 'react-native';
import { TRANSITOUS_PRIVACY_NOTES } from '../../services/transitous';
import { stationAsPlace } from '../../services/transit-search';
import type { RailPilotStation } from '../../services/transitous-stations';
import { Button, Num, SegmentedControl, Text } from '../../ui';
import { useFeedback } from '../app/feedback';
import { detailDistance } from '../map/distance-reference';
import { useDistanceReference } from '../map/useDistanceReference';
import { usePlannerContext } from '../planner/usePlanner';
import { ProviderBoardView, TransitousDisclosure } from './ProviderBoard';
import { useTransitContext } from './useTransit';

const EVENTS = [{ value: 'departure' as const, label: 'Partenze' }, { value: 'arrival' as const, label: 'Arrivi' }];

/** A pilot rail station: departures or arrivals from Transitous, after its disclosure. */
export function RailStationSheet({ station, now }: { station: RailPilotStation; now: number }) {
  const transit = useTransitContext();
  const { openLink } = useFeedback();
  const { beginRoute } = usePlannerContext();
  const reference = useDistanceReference();
  const distance = detailDistance(reference, station.coordinate);
  const { rail, consent } = transit;
  return <View className="gap-3 py-1">
    <View className="gap-3 px-4">
      <View className="flex-row items-center gap-2">
        <Text accessibilityLabel={`Stazione ferroviaria${distance ? `, ${distance.spoken}` : ''}`} className="flex-1 text-sm text-secondary">
          Stazione ferroviaria{distance ? <> · <Num className="text-sm text-secondary">{distance.label}</Num></> : null}
        </Text>
        <Button variant="quiet" icon="walk-outline" accessibilityLabel="Raggiungi la stazione a piedi"
          onPress={() => { void beginRoute(stationAsPlace(station), 'walk'); }}>A piedi</Button>
      </View>
      <SegmentedControl accessibilityLabel="Partenze o arrivi" options={EVENTS} value={rail.event} onChange={rail.setEvent} />
    </View>
    {!consent.ready ? null : !consent.accepted
      ? <View className="px-4"><TransitousDisclosure text={TRANSITOUS_PRIVACY_NOTES.railBoard} onAccept={transit.acceptTransitous} onLink={openLink} /></View>
      : rail.paused ? <View className="px-4"><Button icon="refresh-outline" onPress={() => rail.setEvent(rail.event)}>
        {rail.event === 'arrival' ? 'Aggiorna arrivi con Transitous' : 'Aggiorna partenze con Transitous'}
      </Button></View>
      : <ProviderBoardView state={rail.board} now={now} onLink={openLink} emptyTitle={rail.event === 'arrival' ? 'Nessun arrivo da mostrare' : 'Nessuna partenza da mostrare'} />}
    <Text className="px-4 text-sm leading-5 text-secondary">Treni e bus Trenitalia della stazione. Gli orari “dichiarati in tempo reale” non indicano quando la fonte li ha aggiornati. Verifica sempre i monitor in stazione.</Text>
  </View>;
}
