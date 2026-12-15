import type { RoadManeuver } from './road-maneuver';

export interface Coordinate { latitude: number; longitude: number }
export type TravelMode = 'walk' | 'bicycle' | 'car' | 'transit';
export type TransitTime = { kind: 'now' } | { kind: 'depart-at' | 'arrive-by'; date: string; time: string };
export interface PlaceFieldCorrection {
  field: 'phone'; originalValue: string; value: string; url: string; checkedAt: string; reason: string;
}
/** What a search result names: a venue, a civic address, a street, or an area such as a neighbourhood. */
export type PlaceKind = 'place' | 'address' | 'street' | 'area';
export interface Place {
  /** Absent means a venue. */
  kind?: PlaceKind;
  id: string; name: string; coordinate: Coordinate; category?: string | null; address?: string | null;
  website?: string | null; phone?: string | null; source: string; attributions: string[];
  /** Source-supplied weekly schedule. It does not establish current opening status. */
  openingHours?: string;
  /** Source tags on mapped amenities. Missing fields are unknown. */
  amenity?: {
    /** The displayed name is a category label, never a business identity. */
    unnamed?: true;
    access?: 'yes' | 'permissive' | 'designated';
    fee?: 'yes' | 'no';
    dispensing?: 'yes' | 'no';
  };
  /** One or more contacts disagree across listings. Disputed values are omitted. */
  conflictingContacts?: boolean;
  /** Recheck a restored business against the local catalogue before offering its contacts. */
  savedSnapshot?: true;
  dataUpdatedAt?: string; confidence?: number | null; operatingStatus?: string | null; distanceMeters?: number;
  fieldCorrections?: PlaceFieldCorrection[];
  /** Per-source records from the local package (dataset, licence, update_time, confidence), when known. */
  provenance?: Record<string, unknown>[];
}
export type SavedPlace = Place;
export interface RouteStep { instruction: string; distanceMeters: number; coordinate?: Coordinate; maneuver?: RoadManeuver }
export interface RouteStop {
  id: string; name: string; code?: string; coordinate?: Coordinate; platformCode?: string;
}
/** A stop the vehicle serves between boarding and alighting, as supplied by the planner. */
export interface RouteIntermediateStop { id: string; name: string; code?: string; coordinate?: Coordinate; arrivalAt?: number }
export interface RouteLeg {
  id: string; mode: string; line?: string; headsign?: string; from: string; to: string;
  fromStop?: RouteStop; toStop?: RouteStop; tripId?: string; serviceDate?: string;
  /** Planner-supplied stops between `fromStop` and `toStop`; absent when the request did not ask for them. */
  intermediateStops?: RouteIntermediateStop[];
  /** Timetable times, only when the planner reports a realtime delay that moves `departureAt`/`arrivalAt`. */
  scheduledDepartureAt?: number; scheduledArrivalAt?: number;
  transitLeg: boolean; interlineWithPreviousLeg: boolean;
  timingStatus: 'scheduled' | 'prediction' | 'cancelled' | 'unknown';
  durationSeconds: number; distanceMeters: number; departureAt?: number; arrivalAt?: number;
  realTime: boolean; geometry: Coordinate[]; steps: RouteStep[];
}
export interface RoutePlan {
  id: string; mode: TravelMode; distanceMeters: number; durationSeconds: number;
  departureAt?: number; arrivalAt?: number;
  walkingDurationSeconds: number; walkingDistanceMeters: number; waitingDurationSeconds: number; transferCount: number;
  geometry: Coordinate[]; legs: RouteLeg[]; source: string; warnings: string[]; fetchedAt: number;
}
export type StopMode = 'metro' | 'tram' | 'bus' | 'rail';
/** A MATO stop. `id` is its gtfsId (`gtt:472`); `code` is the public code, empty when none is published. */
export interface Stop {
  id: string; code: string; name: string; coordinate: Coordinate;
  /** Public line names, when known. A journey or saved stop may list only the line it was opened for. */
  lines: string[];
  /** Leading mode among the serving routes, as supplied by MATO. */
  mode?: StopMode;
  distanceMeters?: number;
}
export type SearchPolicy = 'local-only' | 'local-and-online';
export interface SearchOptions { center: Coordinate; signal?: AbortSignal; policy?: SearchPolicy }
/** Coverage of the local package only; it never describes Photon coverage or completeness. */
export interface PlaceCoverage {
  bounds: [number, number, number, number];
  centerInside: boolean;
  radiusMeters: number | null;
  extent: 'contained' | 'partial' | 'outside' | 'package';
}
export interface SearchResult {
  places: Place[]; warnings: string[]; source: string;
  coverage: PlaceCoverage; resultLimit: number; truncated: boolean;
}
export interface TransitAlert {
  id: string; title: string; description: string; url?: string; source: string;
  /** Matching published selectors for this stop. A route notice need not affect every trip or direction. */
  target?: { scope: 'stop' | 'route' | 'general'; lines: string[] };
}

/**
 * Provider-neutral stop/station board model shared by online transit providers.
 * Each row carries its own provider, retrieval time and (only when the provider supplies one)
 * source update time. Never derive `sourceUpdatedAt` from the retrieval time.
 */
export type TransitBoardProvider = 'transitous';
export type TransitRealtimeState =
  /** Realtime prediction with a provider-supplied source timestamp in `sourceUpdatedAt`. */
  | 'realtime-with-source-time'
  /** The provider flags the time as realtime but supplies no source timestamp. */
  | 'declared-realtime-no-source-time'
  /** Timetable time; the provider states it has no realtime data for this event. */
  | 'scheduled'
  /** The provider reports this event or the entire trip as cancelled. */
  | 'cancelled'
  /** Missing, contradictory or inconsistent realtime information. */
  | 'unknown';
/** How the provider says the shown time was obtained, kept separately from the board state. */
export type TransitTimeBasis = 'observed' | 'predicted' | 'propagated' | 'scheduled' | 'inconsistent' | 'unknown';
export type TransitBoardMode =
  | 'tram' | 'bus' | 'metro' | 'rail-suburban' | 'rail-regional' | 'rail-long-distance' | 'rail-high-speed'
  | 'rail-night' | 'rail' | 'coach' | 'ferry' | 'funicular' | 'aerial-lift' | 'other' | 'unknown';
export interface TransitUpstreamSource {
  /** Operator name as supplied by the provider (e.g. "TRENITALIA", "GTT Servizio Urbano"). */
  operator?: string;
  /** Required upstream attribution, only when the provider's dataset is known and verified. */
  attribution?: string;
  /** Provider-side dataset identifier, preserved for provenance (e.g. "it_trenitalia.gtfs.zip"). */
  dataset?: string;
}
export interface TransitPlatform {
  /** Platform from the static timetable, when supplied separately. */
  scheduled?: string;
  /** Platform as currently published; may or may not include realtime changes. */
  current?: string;
  /** True only when both values are supplied and differ. */
  changed: boolean;
}
export interface TransitBoardRow {
  id: string;
  provider: TransitBoardProvider;
  upstream: TransitUpstreamSource;
  event: 'departure' | 'arrival';
  mode: TransitBoardMode;
  /** Raw provider mode, preserved when `mode` is `unknown` or `other`. */
  providerMode?: string;
  /** Line or service category (e.g. "9", "SFM", "RV"). */
  line?: string;
  /** Train or trip number when distinct from the line (e.g. "26481"). */
  tripNumber?: string;
  /** Provider display label (e.g. "SFM 26481", "TGV INOUI 9255"). */
  displayName?: string;
  headsign?: string;
  /** Exact provider text when `headsign` was corrected for a verified encoding glitch. */
  headsignAsSupplied?: string;
  /** Final stop of the trip, when supplied; useful when the headsign is empty. */
  destination?: string;
  /** Stop where this event happens; may be an equivalent of the requested stop (e.g. another operator's ID). */
  stop: { id: string; name: string; coordinate?: Coordinate };
  scheduledAt?: number;
  /** Realtime time, present only for realtime states. */
  predictedAt?: number;
  /** Time exactly as returned by the provider, even if it is not a confirmed prediction. */
  providerTimeAt?: number;
  timeBasis: TransitTimeBasis;
  realtimeState: TransitRealtimeState;
  /** True when the provider reports the whole trip cancelled (not just this stop). */
  tripCancelled: boolean;
  platform?: TransitPlatform;
  /** Provider trip reference for a trip-details request. Opaque. */
  tripRef?: string;
  retrievedAt: number;
  /** Only when supplied by the provider; never manufactured from `retrievedAt`. */
  sourceUpdatedAt?: number;
}
export interface TransitBoardSnapshot {
  provider: TransitBoardProvider;
  event: 'departure' | 'arrival';
  stop: { id: string; name: string; coordinate?: Coordinate };
  rows: TransitBoardRow[];
  retrievedAt: number;
  /** Earliest time a manual refresh issues a new request; earlier refreshes return this snapshot. */
  nextRefreshAt: number;
  /** Upstream attributions for the rows shown, plus the provider-level sources link. */
  attributions: string[];
  sourcesUrl?: string;
  warnings: string[];
}
export interface TransitTripStop {
  stopId: string; name: string; nameAsSupplied?: string; coordinate?: Coordinate;
  scheduledArrivalAt?: number; scheduledDepartureAt?: number;
  predictedArrivalAt?: number; predictedDepartureAt?: number;
  arrivalBasis: TransitTimeBasis; departureBasis: TransitTimeBasis;
  cancelled: boolean; platform?: TransitPlatform;
}
export interface TransitTripDetails {
  provider: TransitBoardProvider; tripRef: string; upstream: TransitUpstreamSource;
  mode: TransitBoardMode; providerMode?: string; line?: string; tripNumber?: string; displayName?: string;
  headsign?: string; headsignAsSupplied?: string;
  /** Derived from the parsed stop events: realtime if any stop carries a realtime time. */
  realtimeState: TransitRealtimeState; tripCancelled: boolean;
  /** Provider's leg-level realtime flag as supplied; it describes only the first departure and last arrival. */
  endpointRealtimeFlag?: boolean;
  stops: TransitTripStop[];
  retrievedAt: number; nextRefreshAt: number; sourceUpdatedAt?: number;
  attributions: string[]; sourcesUrl?: string; warnings: string[];
}
