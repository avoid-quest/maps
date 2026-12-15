/**
 * Public GTT stops, lines and stop sequences used by the MATO and Transitous mocks. Identifiers,
 * codes, names, coordinates, headsigns and stop orders come from GTT's published GTFS (feed
 * 20261212), as do the in-trip times of lines 4, 11, 13, 56, 58 and M1 towards Fermi. Other offsets,
 * headways and phases are fixture choices. Service runs all day so a test gets departures at any
 * hour. Trip IDs are synthetic but stable for a line, direction, date and start.
 */
export interface FixtureStop { id: string; code: string; name: string; lat: number; lon: number }
export interface FixtureRoute { id: string; shortName: string; longName: string; mode: 'TRAM' | 'BUS' | 'SUBWAY'; type: number }
export interface FixturePattern { route: string; direction: 0 | 1; headsign: string; headwayMinutes: number; phaseMinutes: number; stops: [stopId: string, offsetSeconds: number][] }

export const STOPS: readonly FixtureStop[] = [
  { id: '1687', code: '253', name: 'Fermata 253 - PORTA NUOVA', lat: 45.06263, lon: 7.6775 },
  { id: '1647', code: '249', name: 'Fermata 249 - ARCIVESCOVADO', lat: 45.0668, lon: 7.68037 },
  { id: '1626', code: '247', name: 'Fermata 247 - BERTOLA', lat: 45.06945, lon: 7.68216 },
  { id: '2843', code: '39', name: 'Fermata 39 - PORTA NUOVA', lat: 45.06256, lon: 7.67898 },
  { id: '3634', code: '8224', name: 'METRO PORTA NUOVA', lat: 45.06276, lon: 7.679 },
  { id: '3633', code: '8223', name: 'METRO RE UMBERTO', lat: 45.06453, lon: 7.67403 },
  { id: '3632', code: '8222', name: 'METRO VINZAGLIO', lat: 45.06731, lon: 7.66622 },
  { id: '3631', code: '8221', name: 'METRO PORTA SUSA', lat: 45.06987, lon: 7.66477 },
  { id: '3630', code: '8220', name: 'METRO XVIII DICEMBRE', lat: 45.07377, lon: 7.66805 },
  { id: '1870', code: '27', name: 'Fermata 27 - XVIII DICEMBRE', lat: 45.07412, lon: 7.66819 },
  { id: '3013', code: '467', name: 'Fermata 467 - SICCARDI', lat: 45.0714, lon: 7.67443 },
  { id: '3015', code: '469', name: 'Fermata 469 - BERTOLA', lat: 45.07052, lon: 7.6814 },
  { id: '3018', code: '471', name: 'Fermata 471 - CASTELLO', lat: 45.07039, lon: 7.68537 },
  { id: '3019', code: '472', name: 'Fermata 472 - CASTELLO', lat: 45.07063, lon: 7.68494 },
  { id: '3132', code: '52', name: 'Fermata 52 - BIGLIERI', lat: 45.03403, lon: 7.66779 },
  { id: '630', code: '1562', name: 'Fermata 1562 - GIOBERTI', lat: 45.14315, lon: 7.7825 },
];

export const ROUTES: readonly FixtureRoute[] = [
  { id: '4U', shortName: '4', longName: 'via delle Querce - strada del Drosso', mode: 'TRAM', type: 0 },
  { id: '9U', shortName: '9', longName: "piazza Stampalia - corso Massimo d'Azeglio", mode: 'TRAM', type: 0 },
  { id: '10U', shortName: '10', longName: 'corso Settembrini (feriale)/piazzale Caio Mario (festivo) - piazza Statuto', mode: 'TRAM', type: 0 },
  { id: '13U', shortName: '13', longName: 'piazza Campanella - piazza Gran Madre', mode: 'TRAM', type: 0 },
  { id: '15U', shortName: '15', longName: 'via Brissogne - piazza Coriolano', mode: 'TRAM', type: 0 },
  { id: '11U', shortName: '11', longName: 'via Leopardi (Venaria Reale) - corso Stati Uniti', mode: 'BUS', type: 3 },
  { id: '18U', shortName: '18', longName: 'piazza Sofia - piazzale Caio Mario', mode: 'BUS', type: 3 },
  { id: '35U', shortName: '35', longName: 'via Amendola (Nichelino) - via Artom', mode: 'BUS', type: 3 },
  { id: '55U', shortName: '55', longName: 'via Moncalieri (Grugliasco) - corso Farini', mode: 'BUS', type: 3 },
  { id: '56U', shortName: '56', longName: 'corso Tirreno (Grugliasco) - largo Tabacchi', mode: 'BUS', type: 3 },
  { id: '58U', shortName: '58', longName: 'feriale, via Allason - via Bertola', mode: 'BUS', type: 3 },
  { id: '67U', shortName: '67', longName: 'piazza Marconi (Moncalieri) - piazza Arbarello (feriale)/via Scialoja (festivo)', mode: 'BUS', type: 3 },
  { id: '68U', shortName: '68', longName: 'via Cafasso - via Frejus', mode: 'BUS', type: 3 },
  { id: 'ST2U', shortName: 'STAR 2', longName: "corso Massimo d'Azeglio - corso Bolzano", mode: 'BUS', type: 3 },
  { id: 'SE1U', shortName: 'SE1', longName: 'corso Vercelli (Park Stura) - via Lombardia (Settimo T.se)', mode: 'BUS', type: 3 },
  { id: 'METROU', shortName: 'M1', longName: 'metropolitana, stazione Fermi (Collegno) - stazione Bengasi', mode: 'SUBWAY', type: 1 },
];

export const PATTERNS: readonly FixturePattern[] = [
  // Plan legs: tram 4 (direct), M1 then tram 13 (one transfer at XVIII Dicembre).
  { route: '4U', direction: 0, headsign: 'FALCHERA', headwayMinutes: 6, phaseMinutes: 1, stops: [['1687', 0], ['1647', 194], ['1626', 316]] },
  { route: 'METROU', direction: 0, headsign: 'METRO FERMI', headwayMinutes: 4, phaseMinutes: 0, stops: [['3634', 0], ['3633', 60], ['3632', 180], ['3631', 300], ['3630', 360]] },
  { route: 'METROU', direction: 1, headsign: 'METRO BENGASI', headwayMinutes: 4, phaseMinutes: 2, stops: [['3630', 0], ['3631', 60], ['3632', 180], ['3633', 300], ['3634', 360]] },
  { route: '13U', direction: 1, headsign: 'BORGO PO, PIAZZA GRAN MADRE', headwayMinutes: 8, phaseMinutes: 3, stops: [['1870', 0], ['3013', 125], ['3015', 245], ['3018', 312]] },
  { route: '56U', direction: 1, headsign: 'MADONNA DEL PILONE, LARGO TABACCHI', headwayMinutes: 10, phaseMinutes: 4, stops: [['1870', 0], ['3013', 140], ['3015', 275], ['3018', 350]] },
  { route: '10U', direction: 1, headsign: 'MIRAFIORI SUD, CORSO SETTEMBRINI', headwayMinutes: 10, phaseMinutes: 7, stops: [['1870', 0]] },
  { route: '13U', direction: 0, headsign: 'PARELLA, PIAZZA CAMPANELLA', headwayMinutes: 8, phaseMinutes: 5, stops: [['3019', 0]] },
  { route: '15U', direction: 0, headsign: 'BORGATA LESNA, VIA BRISSOGNE', headwayMinutes: 9, phaseMinutes: 2, stops: [['3019', 0]] },
  { route: '15U', direction: 1, headsign: 'SASSI, PIAZZA CORIOLANO', headwayMinutes: 9, phaseMinutes: 6, stops: [['3018', 0]] },
  { route: '55U', direction: 0, headsign: 'GERBIDO, VIA MONCALIERI', headwayMinutes: 12, phaseMinutes: 3, stops: [['3019', 0]] },
  { route: '55U', direction: 1, headsign: 'VANCHIGLIA, CORSO FARINI', headwayMinutes: 12, phaseMinutes: 9, stops: [['3018', 0]] },
  { route: '56U', direction: 0, headsign: 'TIRRENO', headwayMinutes: 10, phaseMinutes: 8, stops: [['3019', 0]] },
  { route: 'ST2U', direction: 1, headsign: 'PORTA SUSA, CORSO BOLZANO', headwayMinutes: 15, phaseMinutes: 11, stops: [['3019', 0]] },
  { route: '11U', direction: 0, headsign: 'VENARIA REALE, VIA LEOPARDI', headwayMinutes: 15, phaseMinutes: 4, stops: [['1687', 0], ['1647', 126]] },
  { route: '58U', direction: 1, headsign: 'CENTRO, VIA BERTOLA', headwayMinutes: 12, phaseMinutes: 10, stops: [['1687', 0], ['1647', 120]] },
  { route: '9U', direction: 1, headsign: "SAN SALVARIO, CORSO D'AZEGLIO (TO EXPO)", headwayMinutes: 10, phaseMinutes: 1, stops: [['2843', 0]] },
  { route: '35U', direction: 0, headsign: 'AMENDOLA', headwayMinutes: 15, phaseMinutes: 5, stops: [['2843', 0], ['3132', 840]] },
  { route: '67U', direction: 0, headsign: 'MOLINETTE EST', headwayMinutes: 12, phaseMinutes: 2, stops: [['2843', 0]] },
  { route: '68U', direction: 0, headsign: 'CAFASSO', headwayMinutes: 10, phaseMinutes: 6, stops: [['2843', 0]] },
  { route: '18U', direction: 1, headsign: 'MIRAFIORI SUD, P.LE CAIO MARIO', headwayMinutes: 12, phaseMinutes: 8, stops: [['3132', 0]] },
  { route: 'SE1U', direction: 0, headsign: 'PARK STURA', headwayMinutes: 30, phaseMinutes: 13, stops: [['630', 0]] },
];

export const stopById = new Map(STOPS.map(stop => [stop.id, stop]));
export const routeById = new Map(ROUTES.map(route => [route.id, route]));
