import licenses from '../data/licenses.json';
import localities from '../data/localities.json';
import manifest from '../data/manifest.json';
import { meta as osm, civicRecords, pois } from '../data/osm-manifest.json';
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
    {
      name: 'Telecamere, controlli e ZTL',
      text: 'Telecamere, lettori di targhe, autovelox, controlli al semaforo, ZTL e sedi di polizia, militari e carcerarie mappati dai volontari di OpenStreetMap (© OpenStreetMap contributors · ODbL 1.0), estratti con Overpass; la data è indicata in Livelli. Dati incompleti: dove manca un simbolo possono esserci telecamere o controlli non mappati, e per ZTL e limiti valgono i cartelli. I livelli e gli avvisi sul percorso sono calcolati sul dispositivo. Con gli aggiornamenti automatici attivi, circa ogni settimana e solo con l’app aperta, il telefono ripete la stessa richiesta a un server Overpass pubblico (ovp.dresel.systems), uguale per tutti: il servizio vede l’indirizzo IP e l’ora, non la posizione.',
      url: `https://github.com/avoid-quest/maps/blob/${ref}/docs/development/osm-surveillance.md`,
    },
    {
      name: 'Varchi ZTL di Torino',
      text: 'Varchi con telecamera e orario feriale della ZTL Centrale: Città di Torino / 5T, open data con licenza IODL 2.0. Il file dichiara la propria data di produzione e di validità, mostrate nell’app: può non essere aggiornato. Con gli aggiornamenti automatici attivi il telefono lo riscarica circa ogni settimana da opendata.5t.torino.it, con una richiesta uguale per tutti.',
      url: 'https://www.muoversiatorino.it/it/open-data/',
    },
    {
      name: 'Parcheggi di Torino',
      text: 'Posti liberi nei parcheggi monitorati: Città di Torino / 5T, open data con licenza IODL 2.0. Richiesti solo con il livello Parcheggi acceso o da un parcheggio aperto, al massimo una volta al minuto: la richiesta è uguale per tutti e 5T vede l’indirizzo IP e l’ora, non la posizione. I numeri non restano sul dispositivo e possono non valere all’arrivo.',
      url: 'https://www.muoversiatorino.it/it/open-data/',
    },
    { name: 'Luoghi', text: `Overture Maps Foundation. Pacchetto di ${manifest.places.count.toLocaleString('it-IT')} record, release ${manifest.places.release}; estensione indicata dal confine tratteggiato sulla mappa. Dati incompleti; fonti e licenze conservate per ogni luogo.`, url: 'https://docs.overturemaps.org/attribution/' },
    { name: 'Ricerca online', text: 'Photon / OpenStreetMap: se la ricerca online è abilitata, il servizio riceve i nomi e gli indirizzi cercati e il centro della mappa arrotondato a due decimali. Se Photon non trova una ricerca che nomina un quartiere (per esempio «Eataly Lingotto»), una seconda richiesta invia le altre parole con il punto pubblico OpenStreetMap di quel quartiere al posto del centro mappa. Categorie, codici di fermata e linee non vengono mai inviati a Photon. Nessuna disponibilità garantita.', url: 'https://photon.komoot.io' },
    { name: 'Quartieri', text: `${localities.localities.length} nomi di quartiere con il loro punto OpenStreetMap (© OpenStreetMap contributors · ODbL), estratti il ${localities.retrievedAt}: servono a leggere ricerche come «bar San Salvario». Aree approssimate, non confini.`, url: 'https://www.openstreetmap.org/copyright' },
    { name: 'Comuni italiani · GeoNames', text: 'Nomi e posizioni indicative di una selezione di comuni. Dati GeoNames (geonames.org) del 14/12/2026, adattati per la ricerca locale e il controllo degli indirizzi. Licenza CC BY 4.0.', url: 'https://creativecommons.org/licenses/by/4.0/' },
    { name: 'Percorsi stradali', text: 'FOSSGIS / OpenStreetMap: partenza e destinazione inviate al servizio e registrate nei log. Massimo una richiesta al secondo; servizio pubblico per uso moderato.', url: 'https://www.openstreetmap.org/fixthemap' },
    { name: 'Fermate, partenze e avvisi', text: 'MATO / 5T (Muoversi a Torino), servizio pubblico senza chiave; dati degli operatori, tra cui GTT S.p.A. – Gruppo Torinese Trasporti. Le partenze sono richieste quando apri una fermata e aggiornate ogni 30 secondi solo mentre la vedi, con l’app in primo piano: MATO riceve il codice della fermata. Le fermate vicine, i codici e i nomi delle fermate vengono dall’elenco sul dispositivo (fermate GTT incluse nell’app; l’elenco che il telefono rinnova da MATO circa ogni settimana comprende gli altri operatori): nessuna richiesta. La ricerca invia a MATO solo il nome di una linea, mai il testo digitato né la tua posizione. Fonte dei dati GTT: GTT S.p.A. – Gruppo Torinese Trasporti, https://www.gtt.to.it. Le previsioni MATO non indicano l’ora di aggiornamento della fonte. Le ultime partenze restano sul dispositivo per al massimo 6 ore: non contengono la tua posizione, ma rivelano le fermate aperte di recente. Licenza di riuso, quote e continuità del servizio non verificate.', url: 'https://mato.muoversiatorino.it/' },
    { name: 'Treni e Transitous', text: 'Solo su richiesta, Transitous (api.transitous.org) riceve il codice della stazione selezionata, mai la tua posizione. Un tabellone aperto si aggiorna circa ogni 75 secondi mentre lo vedi, se gli aggiornamenti automatici sono attivi. Conserva indirizzo IP, ora, URL e nome e versione dell’app per un massimo di 2 giorni. Dati per uso non commerciale da BusOne (https://busone.app) and Trenitalia. Le previsioni possono essere prive dell’ora di aggiornamento della fonte.', url: 'https://transitous.org/sources/' },
    { name: 'Viaggi pubblici', text: 'MATO / 5T: partenza, destinazione e orario inviati al servizio. Integrazione sperimentale; licenza di riuso API, quote e continuità non verificate.', url: 'https://mato.muoversiatorino.it/' },
  ];
}
