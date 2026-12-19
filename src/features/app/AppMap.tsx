import type { Coordinate, Place } from "../../domain/types";
import { disputedPin } from "../../services/branch-review";
import { pointAsPlace } from "../../services/coordinate-query";
import { validCoordinate } from "../../services/geo";
import { enrichMapPlace } from "../../services/search";
import { parkingLot, parkingPlace } from "../../services/parking";
import { listedStop, stopsAround } from "../../services/stop-list";
import { stopAsPlace } from "../../services/transit-search";
import { matchJourneyStop } from "../../services/transit-stop-matching";
import { dataUpdates } from "../../services/data-updates";
import { layerPreferences } from "../../services/layer-preferences";
import { osmFacility } from "../../services/osm-venues";
import { ROLE_LABELS } from "../../services/pin-names";
import { watchData, watchFeature, watchPlace } from "../../services/surveillance";
import { useMemo, useRef, useSyncExternalStore } from "react";
import { View } from "react-native";
import { toCoordinate, toMapCoordinate } from "../map/coordinates";
import MapCanvas from "../map/MapCanvas";
import type { MapCompass } from "../map/map-compass";
import type { MapCoordinate, MapMarker, MapRoute, MapScreenPoint } from "../map/MapCanvas.types";
import { matchingStop, stopLabel } from "../map/map-selection";
import { placeMarker, resultMarkers, stopMarker, taskMarkers } from "../map/map-layers";
import { nextStopsWindow, zoneStates, type MapOverlays, type OverlaySource, type ParkingPin, type SavedPin, type StopWindow } from "../map/map-overlays";
import { parkingStale } from "../map/parking-text";
import { useParking } from "../map/useParking";
import { placeResultFrame, plannerCoversPoint, resultFrameBounds } from "../map/map-presentation";
import { searchMapStops, searchRows } from "../search/search-rows";
import { useMapContext } from "../map/useMapModel";
import { useNavigationContext } from "../navigation/useNavigation";
import { sessionPlan } from "../navigation/transit-follow";
import { boardingMarkers, transitMapGeometry, transitTarget } from "../navigation/transit-map";
import { useGuidanceCamera } from "../navigation/useGuidanceCamera";
import { useGuidanceTrace } from "../navigation/guidance-trace";
import type { GuidanceViewport } from "../navigation/guidance-camera";
import { usePlacesContext } from "../places/usePlaces";
import { usePlannerContext } from "../planner/usePlanner";
import { useSearchContext } from "../search/useSearch";
import { useTransitContext } from "../transit/useTransit";
import { savedSections } from "../transit/saved-travel-panel";
import { boardStop, detailKey, mapEndpoint, plannerInFront, rootTab, selectedPlace, selectedStation, topTask } from "./task-model";
import { useTaskState } from "./useTaskModel";
import { useSheet } from "./sheet";
import { useNow } from "./useNow";
import { useTheme } from "../../theme";

const selectLayers = () => layerPreferences.getSnapshot().layers;
const selectDataRevision = () => dataUpdates.getSnapshot().revision;

/** The one mounted map: task pins, planning or guidance route, and camera intent. */
export function AppMap({ height, compass, covered, padding, originAbove, attributionLeft, attributionTop, guidanceViewport }: {
  height: number;
  compass: MapCompass;
  covered: boolean;
  /** The unobscured map between the guidance banner and the bottom strip. */
  guidanceViewport: GuidanceViewport;
  padding: { top: number; right: number; bottom: number; left: number };
  originAbove: boolean;
  attributionLeft: number;
  attributionTop: number;
}) {
  const theme = useTheme();
  const tasks = useTaskState();
  const sheet = useSheet();
  const { camera, location, userPanned } = useMapContext();
  const navigation = useNavigationContext();
  const search = useSearchContext();
  const places = usePlacesContext();
  const transit = useTransitContext();
  const planner = usePlannerContext();
  const tab = rootTab(tasks);
  const selection = selectedPlace(tasks);
  const selected = selection && disputedPin(selection) ? null : selection;
  const openedBoard = boardStop(tasks);
  const board = transit.stop;
  const station = selectedStation(tasks);
  const top = topTask(tasks);
  const picking = mapEndpoint(tasks);
  const navigating = navigation.visible;
  const selectable = !navigating && !planner.task && top.kind !== "settings";
  const searchPlaces = search.result.places;
  const saved = tasks.root.kind === "saved" ? savedSections(transit.savedTravel, places.saved.length, tasks.root.section).current : undefined;
  const shownPlaces = useMemo(() => tab === "saved" ? saved === "places" ? places.saved.filter(item => !disputedPin(item)) : [] : search.hasSearch ? searchPlaces : [],
    [tab, saved, places.saved, search.hasSearch, searchPlaces]);
  const nearbyStops = transit.nearbyStops;
  // A typed stop code or line leads the results; its stops are pinned and framed.
  const searchStops = useMemo(() => tab === "explore" && search.hasSearch
    ? searchMapStops(search.transit, searchPlaces.length) : { pinned: [], framed: [] }, [tab, search.hasSearch, search.transit, searchPlaces.length]);
  const leadStops = useMemo(() => saved === "stops"
    ? transit.savedTravel.stops.flatMap(item => item.current ? [item.current] : [])
    : searchStops.pinned, [saved, transit.savedTravel, searchStops.pinned]);
  const origin = planner.task?.origin;
  const route = planner.routes.route;
  const preview = !navigating && plannerInFront(tasks) && planner.mode === "transit" && route?.mode === "transit" ? route : null;
  const boardings = useMemo(() => preview ? boardingMarkers(preview, matchJourneyStop) : [], [preview]);
  const step = top.kind === "roadSteps" && top.index !== undefined ? planner.steps[top.index] : undefined;
  const markers = useMemo(() => {
    if (station) return [{ id: `rail:${station.key}`, coordinate: toMapCoordinate(station.coordinate), label: station.name, kind: "stop" } satisfies MapMarker];
    const listed = tab === "transit" ? nearbyStops.map(stopMarker)
      : tab === "explore" && leadStops.length ? resultMarkers(searchRows(shownPlaces, search.transit, search.term))
        : [...leadStops.map(stopMarker), ...shownPlaces.map(placeMarker)];
    const pins = taskMarkers(listed, selected, board, !planner.task);
    for (const pin of pins) {
      const label = places.pinNames?.get(pin.id);
      if (label) pin.label = label;
      else if (planner.task && pin.id === selected?.id && pin.id.startsWith("point:")) pin.label = "Arrivo";
    }
    if (origin?.ready) pins.unshift({
      id: "route:origin", coordinate: toMapCoordinate(origin.coordinate), kind: "origin", labelAbove: originAbove,
      label: (origin.place?.category === "Fermata" || origin.place?.category === "Fermata GTT") ? `Da ${origin.label}` : "Partenza",
    });
    if (step?.coordinate) pins.push({ id: "route:step", kind: "place", coordinate: toMapCoordinate(step.coordinate) });
    pins.push(...boardings);
    return pins;
  }, [tab, station, nearbyStops, leadStops, shownPlaces, selected, board, origin, originAbove, planner.task, step, boardings, places.pinNames, search.transit, search.term]);
  // Submitted searches and category choices frame their settled results once (see MapCanvas).
  const frame = search.frame;
  const resultFrame = useMemo(() => {
    if (tab !== "explore" || !search.hasSearch || !frame) return undefined;
    const ready = frame.settled && !selected && !openedBoard;
    const view = !ready ? { bounds: null } : searchStops.framed.length
      ? { bounds: resultFrameBounds(searchStops.framed.map(stop => stop.coordinate), search.center) }
      : placeResultFrame(searchPlaces, search.center);
    return { key: frame.key, ready, ...view };
  }, [tab, search.hasSearch, frame, selected, openedBoard, searchPlaces, searchStops, search.center]);
  const routeEndpoints = useMemo(() => origin?.ready && selected
    ? [toMapCoordinate(origin.coordinate), toMapCoordinate(selected.coordinate), ...boardings.map(pin => pin.coordinate)] : undefined, [origin, selected, boardings]);
  const routeGeometry = useMemo<MapRoute | null>(() => {
    if (!route) return null;
    if (route.mode === "transit") return transitMapGeometry(route.legs);
    return route.geometry.length > 1 ? { type: "LineString", coordinates: route.geometry.map(toMapCoordinate) } : null;
  }, [route]);
  const navGeometry = navigation.snapshot.route?.geometry;
  const activePlan = sessionPlan(navigation.snapshot, navigation.transitPlan);
  const navMode = navigation.snapshot.mode;
  const navRoute = useMemo<MapRoute | null>(() => {
    if (navMode === "transit") return activePlan ? transitMapGeometry(activePlan.legs) : null;
    return navGeometry && navGeometry.length > 1 ? { type: "LineString", coordinates: navGeometry.map(toMapCoordinate) } : null;
  }, [navGeometry, activePlan, navMode]);
  const target = transitTarget(navigation.snapshot, navigation.transitPlan);
  const navCenter = navigation.snapshot.location ?? navigation.snapshot.destination ?? camera.center;
  function markerLine(id: string) {
    if (saved === "stops") return transit.savedStop(id)?.line;
    const line = tab === "explore" ? search.transit.line : undefined;
    return line?.stops.some(item => item.id === id) ? line.name : undefined;
  }
  function choosePoint(point: MapScreenPoint, coordinate: Coordinate, place?: Place) {
    planner.choosePoint(coordinate, place, plannerCoversPoint(point, height, padding, sheet.heights.current?.half));
  }
  function pickPoint(at: MapCoordinate, point: MapScreenPoint) {
    const coordinate = toCoordinate(at);
    if (!validCoordinate(coordinate)) return;
    if (picking) choosePoint(point, coordinate);
    else if (selectable) places.openPlace(pointAsPlace(coordinate, "Punto scelto sulla mappa"));
  }
  function selectPoi(place: Place, point: MapScreenPoint) {
    // A stop label opens the board of the one listed stop it names; otherwise its place sheet
    // lists the nearby departures.
    const stop = stopLabel(place) ? matchingStop(place, stopsAround(place.coordinate, 50)) : null;
    if (picking) {
      const endpoint = stop ? stopAsPlace(stop) : place;
      choosePoint(point, endpoint.coordinate, endpoint);
    } else if (stop) transit.openStop(stop);
    else places.openPlace(place.amenity?.unnamed ? place : enrichMapPlace(place));
  }
  // Optional layers: the user's places and what the bundled OpenStreetMap extracts know.
  const layers = useSyncExternalStore(layerPreferences.subscribe, selectLayers, selectLayers);
  // A copy refreshed on the phone redraws the layers built from the previous one.
  const revision = useSyncExternalStore(dataUpdates.subscribe, selectDataRevision, selectDataRevision);
  // Car parks with their free spaces, asked of 5T only while the layer is on.
  const parked = useParking(layers.parking && !navigating);
  // Only tick the map when a time-dependent layer (ZTL rules or parking freshness) is actually drawn.
  const now = useNow(30_000, !navigating && (layers.zones || (layers.parking && !!parked)));
  const zoneKey = useMemo(() => {
    if (!layers.zones) return "";
    try { return zoneStates(watchData().zones, new Date(now)); } catch { return ""; }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `revision` stands for the data read inside.
  }, [layers.zones, now, revision]);
  const savedPins = useMemo<SavedPin[]>(() => {
    // The Salvati list already pins them as its results.
    if (!layers.saved || saved === "places") return [];
    const shown = new Set(markers.map(marker => marker.id));
    return places.saved.filter(place => !disputedPin(place) && !shown.has(place.id)).map(place => {
      const role = places.notes?.get(place.id)?.role;
      return {
        id: place.id, coordinate: toMapCoordinate(place.coordinate), icon: role ?? "saved",
        label: places.pinNames?.get(place.id) ?? (role ? ROLE_LABELS[role] : place.name),
      };
    });
  }, [layers.saved, saved, markers, places.saved, places.notes, places.pinNames]);
  // A count the source measured a while ago is not drawn as if it were current.
  const parkedStale = !!parked && parkingStale(parked, now);
  const parkingPins = useMemo<ParkingPin[]>(() => layers.parking && parked ? parked.lots.map(lot =>
    ({ id: `parking:5t:${lot.id}`, coordinate: toMapCoordinate(lot.coordinate), label: lot.free === null || parkedStale ? "?" : String(lot.free) })) : [], [layers.parking, parked, parkedStale]);
  const stopsWindowRef = useRef<StopWindow | null>(null);
  const stopsWindow = nextStopsWindow(stopsWindowRef.current, !navigating && layers.stops, camera.viewCenter ?? camera.center, camera.viewZoom ?? camera.zoom ?? 14.5);
  stopsWindowRef.current = stopsWindow;
  const overlays = useMemo<MapOverlays | null>(() => navigating ? null : {
    saved: savedPins, parking: parkingPins, stops: stopsWindow, water: layers.water, toilets: layers.toilets, zones: layers.zones, enforcement: layers.enforcement,
    cameras: layers.cameras, sites: layers.sites, cycleways: layers.cycleways, zoneStates: zoneKey, revision,
  }, [navigating, savedPins, parkingPins, stopsWindow, layers, zoneKey, revision]);
  function pressOverlay(source: OverlaySource, id: string, at: MapCoordinate) {
    if (source === "overlay-saved") {
      const place = places.saved.find(item => item.id === id);
      if (place) places.openPlace(place);
    } else if (source === "overlay-parking") {
      const lot = parkingLot(id, parked);
      if (lot) places.openPlace(parkingPlace(lot));
    } else if (source === "overlay-stops") {
      // A stop symbol opens its departures: the stop is known, so nothing is matched by name.
      const stop = listedStop(id.slice("stop:".length));
      if (stop) transit.openStop(stop);
    } else if (source === "overlay-water" || source === "overlay-toilets") {
      const place = osmFacility(id);
      if (place) places.openPlace(place);
    } else {
      const feature = watchFeature(id);
      if (feature) places.openPlace(watchPlace(feature, feature.kind === "zone" ? toCoordinate(at) : undefined));
    }
  }
  // Road guidance: the app-controlled first-person camera; the map never follows on its own.
  const guidance = useGuidanceCamera({ snapshot: navigation.snapshot, camera, viewport: guidanceViewport, active: navigating, transitPlan: navigation.transitPlan });
  useGuidanceTrace(navigation.snapshot, guidance);
  return (
    <View testID="map-viewport" collapsable={false} accessibilityElementsHidden={covered}
      importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
      style={{ position: "absolute", top: 0, left: 0, right: 0, height, backgroundColor: theme.map.background }}>
      <MapCanvas
        compass={compass}
        center={toMapCoordinate(navigating ? navCenter : camera.center)}
        markers={navigating ? guidance?.endpoints?.markers ?? (target ? [target] : []) : markers}
        selectedMarkerId={navigating ? guidance?.endpoints?.selected ?? target?.id : step ? "route:step" : board?.id ?? (station ? `rail:${station.key}` : selected?.id)}
        userLocation={navigating ? !guidance && navigation.snapshot.location ? toMapCoordinate(navigation.snapshot.location) : null : location.usableForDistances && location.coordinate ? toMapCoordinate(location.coordinate) : null}
        guidance={guidance}
        overlays={overlays}
        // A planner, an endpoint choice and settings own map taps: layer symbols then let them through.
        onPressOverlay={selectable ? pressOverlay : undefined}
        route={navigating ? navRoute : routeGeometry}
        routeFitKey={navigating ? undefined : planner.fitKey}
        routeUnavailable={!navigating && !routeGeometry && (!!planner.routes.error || !!route)}
        preserveRouteView={top.kind === "journeyStop" || top.kind === "roadSteps" || (planner.routes.resumed && camera.frameRevision === 0)}
        routeEndpoints={navigating ? undefined : routeEndpoints}
        resultFrame={navigating ? undefined : resultFrame}
        // Guidance follows the live position: those camera moves are never the saved browsing view.
        onViewChanged={navigating ? undefined : (coordinate, zoom) => camera.viewSettled(toCoordinate(coordinate), zoom)}
        cameraPadding={padding}
        attributionLeft={attributionLeft}
        attributionTop={attributionTop}
        followLocation={navigating ? guidance ? false : camera.following : undefined}
        coverageBounds={!navigating && tab === "explore" && search.hasSearch && !selected ? search.result.coverage.bounds : undefined}
        zoom={navigating ? 17 : camera.zoom}
        cameraRevision={camera.revision}
        selectionKey={`${navigating}:${detailKey(tasks)}:${planner.task?.session}:${picking}:${search.term}`}
        onMapPress={!navigating && picking ? pickPoint : undefined}
        onDropPin={!navigating && (picking || selectable) ? pickPoint : undefined}
        onPressPlace={selectable || (!navigating && picking) ? selectPoi : undefined}
        onGestureStart={navigating ? undefined : () => {
          camera.touch("gesture");
          if (location.locating) location.cancel();
        }}
        onRegionChanged={(coordinate, zoom) => {
          // Guidance enters free at gesture start (see MapCanvas); this settles later.
          if (navigating) { if (!guidance) camera.stopFollowing(); return; }
          userPanned(toCoordinate(coordinate), zoom);
        }}
        onPressMarker={(id, point) => {
          if (navigating) return;
          if (picking) {
            const marker = markers.find((item) => item.id === id);
            const stop = (tab === "transit" ? nearbyStops : leadStops).find(item => item.id === id);
            if (marker) choosePoint(point, toCoordinate(marker.coordinate), stop ? stopAsPlace(stop, markerLine(id)) : shownPlaces.find(place => place.id === id));
            return;
          }
          const boarding = boardings.find(pin => pin.id === id);
          if (boarding) {
            transit.openJourneyStop(boarding.stop, boarding.line);
            return;
          }
          if (!selectable || selected?.id === id || board?.id === id) return;
          if (tab === "transit") {
            const next = nearbyStops.find((item) => item.id === id);
            if (next) transit.openStop(next);
          } else {
            const stop = leadStops.find((item) => item.id === id);
            if (stop) {
              transit.openStop(stop, markerLine(id));
              return;
            }
            const next = shownPlaces.find((item) => item.id === id);
            if (next) places.openPlace(next);
          }
        }}
      />
    </View>
  );
}
