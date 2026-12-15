import licenses from '../data/licenses.json';
import localities from '../data/localities.json';
import manifest from '../data/manifest.json';
import { meta as osm, civicRecords, pois } from '../data/osm-manifest.json';
import { mirrorHosts } from '../transit-data/config';
import { STOP_LIVE_DISCLOSURE, STOP_LIVE_SETTING } from '../transit-data/stop-live';
export const DATA_LICENSES = licenses;
export const DATA_MANIFEST = manifest;

/** Public Android builds identify the matching machine-readable ODbL files.
 * Only accept a complete revision. A development build can have uncommitted data. */
export function providerNotices(revision?: unknown) {
  const ref = typeof revision === 'string' && /^[a-f0-9]{40}$/.test(revision) ? revision : 'main';
  return [
    { name: 'Mappe', text: 'OpenFreeMap · OpenMapTiles · © OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' },
    { name: 'Indirizzi e luoghi sul dispositivo', text: `${osm.attribution} · ODbL 1.0. Estratto BBBike del ${osm.osmTimestamp.slice(0, 10).split('-').reverse().join('/')} con strade, località, ${civicRecords.toLocaleString('it-IT')} civici e ${pois.toLocaleString('it-IT')} luoghi. Copertura parziale. Orari e contatti possono essere cambiati.`, url: osm.creditUrl },
    {
      name: 'Dati OpenStreetMap',
      text: 'Dati modificati della ricerca, scaricabili gratuitamente con licenza ODbL 1.0.' +
        (ref === 'main' ? ' I dati di questa versione di sviluppo possono essere diversi.' : ''),
      url: `https://github.com/avoid-quest/maps/blob/${ref}/docs/development/osm-places.md`,
    },
    { name: 'Luoghi', text: `Overture Maps Foundation. Pacchetto di ${manifest.places.count.toLocaleString('it-IT')} record, release ${manifest.places.release}; estensione indicata dal confine tratteggiato sulla mappa. Dati incompleti; fonti e licenze conservate per ogni luogo.`, url: 'https://docs.overturemaps.org/attribution/' },
    { name: 'Ricerca online', text: 'Photon / OpenStreetMap: se la ricerca online è abilitata, il servizio riceve i nomi e gli indirizzi cercati e il centro della mappa arrotondato a due decimali. Se Photon non trova una ricerca che nomina un quartiere (per esempio «Eataly Lingotto»), una seconda richiesta invia le altre parole con il punto pubblico OpenStreetMap di quel quartiere al posto del centro mappa. Categorie, fermate e linee sono cercate solo sul dispositivo. Nessuna disponibilità garantita.', url: 'https://photon.komoot.io' },
    { name: 'Quartieri', text: `${localities.localities.length} nomi di quartiere con il loro punto OpenStreetMap (© OpenStreetMap contributors · ODbL), estratti il ${localities.retrievedAt}: servono a leggere ricerche come «bar San Salvario». Aree approssimate, non confini.`, url: 'https://www.openstreetmap.org/copyright' },
    { name: 'Comuni italiani · GeoNames', text: 'Nomi e posizioni indicative di una selezione di comuni. Dati GeoNames (geonames.org) del 14/12/2026, adattati per la ricerca locale e il controllo degli indirizzi. Licenza CC BY 4.0.', url: 'https://creativecommons.org/licenses/by/4.0/' },
    { name: 'Percorsi stradali', text: 'FOSSGIS / OpenStreetMap: partenza e destinazione inviate al servizio e registrate nei log. Massimo una richiesta al secondo; servizio pubblico per uso moderato.', url: 'https://www.openstreetmap.org/fixthemap' },
    { name: 'Fermate e previsioni', text: `Data source: GTT S.p.A. – Gruppo Torinese Trasporti. Dati per uso non commerciale. Orari programmati GTT ${manifest.gtt.version} inclusi nell’app; ${mirrorHosts().length ? `versioni più recenti verificate tramite hash vengono scaricate da ${mirrorHosts().join(', ')} (il server vede indirizzo IP e ora della richiesta, non la fermata né la posizione).` : 'gli aggiornamenti arrivano con le nuove versioni dell’app; quando GTT cambia i codici delle corse l’app legge da gtt.to.it solo l’elenco corse e i calendari (non la fermata né la posizione).'} Il feed tempo reale è scaricato per l’intera città: non contiene la tua posizione né la fermata scelta.`, url: 'https://www.gtt.to.it' },
    { name: STOP_LIVE_SETTING, text: STOP_LIVE_DISCLOSURE, url: 'https://www.gtt.to.it' },
    { name: 'Treni e Transitous', text: 'Solo su richiesta, Transitous (api.transitous.org) riceve il codice della stazione o della fermata selezionata, mai la tua posizione. Conserva indirizzo IP, ora, URL e nome e versione dell’app per un massimo di 2 giorni. Dati per uso non commerciale da BusOne (https://busone.app) and Trenitalia e da BusOne (https://busone.app) and GTT. Le previsioni possono essere prive dell’ora di aggiornamento della fonte.', url: 'https://transitous.org/sources/' },
    { name: 'Orari GTT: identità delle corse', text: 'Quando GTT riassegna gli identificativi delle corse, l’app legge direttamente dall’archivio orari ufficiale GTT (www.gtt.to.it) solo l’elenco corse e i calendari, con richieste parziali condizionali al massimo una volta al giorno (con «Aggiorna orari», al massimo ogni 10 minuti) e solo con una bacheca aperta. Non invia fermata né posizione; GTT vede indirizzo IP e ora della richiesta.', url: 'https://www.gtt.to.it/open_data/gtt_gtfs.zip' },
    { name: 'Viaggi pubblici', text: 'MATO / 5T: partenza, destinazione e orario inviati al servizio. Integrazione sperimentale; licenza di riuso API, quote e continuità non verificate.', url: 'https://mato.muoversiatorino.it/' },
  ];
}
