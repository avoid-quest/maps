/**
 * Italian display names shared by results, saved places and details. The original
 * tags stay on the source record for attribution, search and deduplication.
 */
const LABELS: Record<string, string> = {
  // Sights and culture
  attraction: 'Attrazione', museum: 'Museo', gallery: 'Galleria d’arte', arts_centre: 'Centro culturale', artwork: 'Opera d’arte',
  monument: 'Monumento', memorial: 'Memoriale', statue: 'Statua', castle: 'Castello', palace: 'Palazzo', ruins: 'Rovine',
  tower: 'Torre', viewpoint: 'Punto panoramico', fountain: 'Fontana', archaeological_site: 'Sito archeologico', zoo: 'Zoo',
  aquarium: 'Acquario', theme_park: 'Parco divertimenti', theatre: 'Teatro', cinema: 'Cinema', library: 'Biblioteca',
  place_of_worship: 'Luogo di culto', church: 'Chiesa', cathedral: 'Cattedrale', chapel: 'Cappella', basilica: 'Basilica',
  synagogue: 'Sinagoga', mosque: 'Moschea', bridge: 'Ponte', information: 'Informazioni turistiche',
  planetarium: 'Planetario', gate: 'Porta', events_venue: 'Spazio per eventi', conference_centre: 'Centro congressi',
  exhibition_centre: 'Centro espositivo', music_school: 'Scuola di musica', language_school: 'Scuola di lingue',
  // Green space and sport
  park: 'Parco', garden: 'Giardino', playground: 'Parco giochi', nature_reserve: 'Riserva naturale', square: 'Piazza',
  sports_centre: 'Centro sportivo', stadium: 'Stadio', pitch: 'Campo sportivo', swimming_pool: 'Piscina', fitness_centre: 'Palestra',
  dog_park: 'Area cani', picnic_site: 'Area picnic', sports_hall: 'Palazzetto dello sport', fitness_station: 'Area fitness',
  dance: 'Sala da ballo', escape_game: 'Escape room', bowling_alley: 'Bowling', miniature_golf: 'Minigolf',
  water_park: 'Parco acquatico', ice_rink: 'Pista di pattinaggio', public_bath: 'Bagni pubblici',
  // Transport
  station: 'Stazione', halt: 'Fermata ferroviaria', platform: 'Banchina', bus_stop: 'Fermata bus', tram_stop: 'Fermata tram',
  bus_station: 'Autostazione', subway: 'Stazione metro', subway_entrance: 'Ingresso metro', parking: 'Parcheggio', bicycle_parking: 'Parcheggio bici',
  bicycle_rental: 'Bike sharing', fuel: 'Distributore', charging_station: 'Ricarica auto', taxi: 'Taxi', aerodrome: 'Aeroporto',
  terminal: 'Terminal', ferry_terminal: 'Imbarco traghetti', bicycle_repair_station: 'Punto riparazione bici',
  car_sharing: 'Car sharing', car_rental: 'Autonoleggio', car_wash: 'Autolavaggio', driving_school: 'Autoscuola',
  car_repair: 'Autofficina', car: 'Rivendita auto', car_parts: 'Ricambi auto', tyres: 'Gommista',
  bicycle: 'Negozio di biciclette', motorcycle: 'Rivendita moto',
  // Services
  hospital: 'Ospedale', clinic: 'Ambulatorio', doctors: 'Medico', dentist: 'Dentista', pharmacy: 'Farmacia', veterinary: 'Veterinario',
  non_dispensing: 'Senza servizio ricette',
  surveillance_camera: 'Telecamera di sorveglianza', plate_reader: 'Lettore di targhe', speed_camera: 'Autovelox',
  red_light_camera: 'Controllo al semaforo', limited_traffic_zone: 'Zona a traffico limitato', ztl_gate: 'Varco ZTL',
  military: 'Area militare', prison: 'Carcere', detention_centre: 'Centro di permanenza per i rimpatri',
  bank: 'Banca', atm: 'Bancomat', post_office: 'Ufficio postale', police: 'Polizia', fire_station: 'Vigili del fuoco',
  townhall: 'Municipio', courthouse: 'Tribunale', embassy: 'Ambasciata', community_centre: 'Centro civico', toilets: 'Servizi igienici',
  drinking_water: 'Acqua potabile', university: 'Università', college: 'Istituto', school: 'Scuola', kindergarten: 'Scuola dell’infanzia',
  water_point: 'Punto acqua', government: 'Ufficio pubblico', parcel_locker: 'Ritiro pacchi', bureau_de_change: 'Cambio valuta',
  laboratory: 'Laboratorio di analisi', blood_donation: 'Donazione di sangue', medical_supply: 'Articoli sanitari',
  hearing_aids: 'Apparecchi acustici', optician: 'Ottico', chemist: 'Prodotti per la casa e la persona', herbalist: 'Erboristeria',
  coworking: 'Coworking', travel_agency: 'Agenzia di viaggi', laundry: 'Lavanderia', dry_cleaning: 'Lavanderia a secco',
  repair: 'Riparazioni', locksmith: 'Servizio chiavi e serrature', shoe_repair: 'Calzolaio', tailor: 'Sartoria',
  pet_grooming: 'Toelettatura', pet: 'Articoli per animali', beauty: 'Centro estetico',
  // Food, lodging and shops
  restaurant: 'Ristorante', cafe: 'Caffè', bar: 'Bar', pub: 'Pub', fast_food: 'Fast food', ice_cream: 'Gelateria', food_court: 'Area ristoro',
  hotel: 'Hotel', hostel: 'Ostello', guest_house: 'Affittacamere', apartment: 'Appartamento', camp_site: 'Campeggio',
  supermarket: 'Supermercato', convenience: 'Minimarket', bakery: 'Panetteria', butcher: 'Macelleria', greengrocer: 'Fruttivendolo',
  clothes: 'Abbigliamento', shoes: 'Calzature', books: 'Libreria', mall: 'Centro commerciale', department_store: 'Grande magazzino',
  marketplace: 'Mercato', hairdresser: 'Parrucchiere', florist: 'Fiorista', newsagent: 'Edicola', tobacco: 'Tabaccheria',
  motel: 'Motel', caravan_site: 'Area camper', nightclub: 'Discoteca', pastry: 'Pasticceria', chocolate: 'Cioccolateria',
  confectionery: 'Negozio di dolci', deli: 'Gastronomia', pasta: 'Pastificio', cheese: 'Formaggeria', dairy: 'Latticini',
  seafood: 'Pescheria', frozen_food: 'Surgelati', health_food: 'Alimenti naturali', food: 'Alimentari', grocery: 'Alimentari',
  farm: 'Vendita di prodotti agricoli', wine: 'Enoteca', alcohol: 'Vini e liquori', beverages: 'Bevande',
  tea: 'Negozio di tè', coffee: 'Negozio di caffè', general: 'Emporio', kiosk: 'Chiosco', second_hand: 'Negozio dell’usato',
  // Personal, home and leisure goods
  jewelry: 'Gioielleria', cosmetics: 'Cosmetici', perfumery: 'Profumeria', fashion_accessories: 'Accessori moda',
  boutique: 'Boutique', bag: 'Borse', leather: 'Pelletteria', baby_goods: 'Articoli per l’infanzia',
  fabric: 'Tessuti', sewing: 'Merceria', carpet: 'Tappeti', furniture: 'Arredamento', kitchen: 'Cucine',
  bathroom_furnishing: 'Arredo bagno', bed: 'Letti e materassi', lighting: 'Illuminazione', antiques: 'Antiquariato',
  appliance: 'Elettrodomestici', houseware: 'Articoli per la casa', hardware: 'Ferramenta', doityourself: 'Fai da te',
  paint: 'Colorificio', garden_centre: 'Giardinaggio', outdoor: 'Articoli per attività all’aperto', sports: 'Articoli sportivi',
  electronics: 'Elettronica', computer: 'Informatica', mobile_phone: 'Telefonia', telecommunication: 'Telecomunicazioni',
  music: 'Negozio di musica', musical_instrument: 'Strumenti musicali', hifi: 'Impianti audio', photo: 'Fotografia',
  camera: 'Articoli fotografici', art: 'Negozio d’arte', craft: 'Articoli per lavori creativi', copyshop: 'Copisteria',
  stationery: 'Cartoleria', ticket: 'Biglietteria', gift: 'Articoli da regalo', toys: 'Giocattoli', games: 'Giochi',
  video_games: 'Videogiochi',
  // Places and addresses
  city: 'Città', town: 'Comune', village: 'Paese', hamlet: 'Frazione', suburb: 'Quartiere', quarter: 'Quartiere',
  neighbourhood: 'Zona', locality: 'Località', house: 'Indirizzo', building: 'Edificio', residential: 'Via', primary: 'Strada',
  road: 'Strada', secondary: 'Strada', tertiary: 'Strada', unclassified: 'Strada', living_street: 'Via', pedestrian: 'Area pedonale',
  footway: 'Percorso pedonale', cycleway: 'Pista ciclabile', service: 'Strada di servizio', river: 'Fiume', stream: 'Torrente',
  canal: 'Canale', lake: 'Lago', peak: 'Vetta', hill: 'Collina', island: 'Isola',
  track: 'Pista', path: 'Sentiero', steps: 'Scalinata', trunk: 'Strada principale', busway: 'Strada riservata ai bus',
  // Other Overture categories
  italian_restaurant: 'Ristorante italiano', pizza_restaurant: 'Pizzeria', pizzeria: 'Pizzeria', coffee_shop: 'Caffetteria',
  wine_bar: 'Enoteca e wine bar', hookah_bar: 'Bar con narghilè', grocery_store: 'Alimentari',
  convenience_store: 'Minimarket', discount_store: 'Discount', clothing_store: 'Abbigliamento',
  fashion_and_apparel_store: 'Abbigliamento', fashion_boutique: 'Boutique', womens_clothing_store: 'Abbigliamento donna',
  childrens_clothing_store: 'Abbigliamento bambini', shopping: 'Negozio', drugstore: 'Cura della persona',
  delicatessen: 'Gastronomia', butcher_shop: 'Macelleria', ice_cream_shop: 'Gelateria', gelato_shop: 'Gelateria',
  dessert_shop: 'Pasticceria', burger_restaurant: 'Hamburger', fast_food_restaurant: 'Fast food',
  doner_kebab_restaurant: 'Kebab', chinese_restaurant: 'Ristorante cinese', japanese_restaurant: 'Ristorante giapponese',
  sushi_restaurant: 'Sushi', vegan_restaurant: 'Ristorante vegano', vegetarian_restaurant: 'Ristorante vegetariano',
  sandwich_shop: 'Paninoteca', beer_bar: 'Birreria', cocktail_bar: 'Cocktail bar', furniture_store: 'Arredamento',
  furniture_accessory_store: 'Accessori per arredamento', fabric_store: 'Tessuti', building_supply_store: 'Materiali edili',
  jewelry_store: 'Gioielleria', mobile_phone_store: 'Telefonia', eyewear_store: 'Ottica', shoe_store: 'Calzature',
  electronics_store: 'Elettronica', hardware_store: 'Ferramenta', auto_dealer: 'Concessionaria',
  tobacco_shop: 'Tabaccheria', appliance_store: 'Elettrodomestici', flowers_and_gifts_store: 'Fiori e regali',
  newspaper_and_magazines_store: 'Edicola', beauty_supply_store: 'Prodotti di bellezza',
  cosmetics_and_fragrance_store: 'Profumeria', smoke_and_vape_store: 'Sigarette elettroniche',
  motorcycle_dealer: 'Concessionaria moto', arts_crafts_and_hobby_store: 'Arte e hobby', pet_store: 'Animali',
  home_improvement_store: 'Fai da te', home_goods_store: 'Articoli per la casa', bookstore: 'Libreria',
  auto_parts_store: 'Ricambi auto', winery: 'Cantina', toy_store: 'Giocattoli', sportswear_store: 'Abbigliamento sportivo',
  // Meals, drinks and food shops
  food_and_drink: 'Ristorazione', bistro: 'Bistrot', diner: 'Tavola calda', cafeteria: 'Tavola calda', friterie: 'Friggitoria',
  steakhouse: 'Steakhouse', brasserie: 'Brasserie', food_truck_stand: 'Chiosco ambulante', pancake_house: 'Pancake',
  piadina_restaurant: 'Piadineria', poke_restaurant: 'Poké', seafood_restaurant: 'Ristorante di pesce',
  chicken_restaurant: 'Specialità di pollo', asian_restaurant: 'Ristorante asiatico', indian_restaurant: 'Ristorante indiano',
  turkish_restaurant: 'Ristorante turco', mexican_restaurant: 'Ristorante messicano', bar_and_grill_restaurant: 'Bar e griglieria',
  brazilian_restaurant: 'Ristorante brasiliano', mediterranean_restaurant: 'Cucina mediterranea', soul_food: 'Cucina soul food',
  bar_tabac: 'Bar tabacchi', lounge: 'Lounge', gastropub: 'Pub con cucina', brewery: 'Birrificio',
  beer_garden: 'Birreria all’aperto', distillery: 'Distilleria', speakeasy: 'Cocktail bar', irish_pub: 'Pub irlandese',
  tea_room: 'Sala da tè', coffee_roastery: 'Torrefazione', coffee_and_tea_supplies: 'Articoli per caffè e tè',
  market: 'Mercato', farmers_market: 'Mercato agricolo', produce_store: 'Fruttivendolo', fishmonger: 'Pescheria',
  seafood_market: 'Mercato del pesce', cheese_shop: 'Formaggeria', pasta_store: 'Pastificio', chocolatier: 'Cioccolateria',
  cupcake_shop: 'Pasticceria', custom_cakes_shop: 'Torte su ordinazione', candy_store: 'Negozio di dolci',
  food_and_beverage_store: 'Alimentari', specialty_foods_store: 'Specialità alimentari', health_food_store: 'Alimenti naturali',
  korean_grocery_store: 'Alimentari coreani', organic_grocery_store: 'Alimentari biologici', herb_and_spice_store: 'Erbe e spezie',
  liquor_store: 'Vini e liquori', beer_wine_spirits_store: 'Birre, vini e liquori',
  // Shops and personal services
  shopping_mall: 'Centro commerciale', superstore: 'Grande magazzino', warehouse_club_store: 'Magazzino per soci',
  flea_market: 'Mercatino dell’usato', second_hand_store: 'Negozio dell’usato', antique_store: 'Antiquariato',
  outlet_store: 'Outlet', auction_house: 'Casa d’aste', gift_shop: 'Articoli da regalo', hobby_shop: 'Articoli per hobby',
  watch_store: 'Orologeria', goldsmith: 'Oreficeria', diamond_dealer: 'Commercio di diamanti', hair_salon: 'Parrucchiere',
  hair_supply_store: 'Prodotti per capelli', hearing_aid_store: 'Apparecchi acustici', medical_supply_store: 'Articoli sanitari',
  vitamin_and_supplement_store: 'Vitamine e integratori', dental_supply_store: 'Forniture dentali', cannabis_dispensary: 'Cannabis',
  fashion_accessories_store: 'Accessori moda', baby_gear_and_nursery_store: 'Articoli per l’infanzia', lingerie_store: 'Intimo',
  mens_clothing_store: 'Abbigliamento uomo', designer_clothing: 'Abbigliamento firmato', bridal_shop: 'Abiti da sposa',
  second_hand_clothing_store: 'Abbigliamento usato', traditional_clothing: 'Abiti tradizionali', fur_clothing: 'Pellicceria',
  maternity_wear: 'Abbigliamento premaman', luggage_store: 'Valigeria', leather_goods_store: 'Pelletteria',
  sporting_goods_store: 'Articoli sportivi', sports_and_recreation: 'Sport e tempo libero', gym: 'Palestra',
  // Home, music and electronics
  nursery_and_gardening_store: 'Giardinaggio', kitchen_supply_store: 'Articoli da cucina', mattress_store: 'Materassi',
  linen_store: 'Biancheria per la casa', carpet_store: 'Tappeti', lighting_store: 'Illuminazione', paint_store: 'Colorificio',
  craft_store: 'Articoli per lavori creativi', party_supply_store: 'Articoli per feste', packing_supply_store: 'Imballaggi',
  computer_store: 'Informatica', office_supply_store: 'Articoli per ufficio', camera_and_photography_store: 'Articoli fotografici',
  video_game_store: 'Videogiochi', comic_books_store: 'Fumetteria', used_bookstore: 'Libreria dell’usato',
  music_and_dvd_store: 'Musica e DVD', vinyl_record_store: 'Dischi in vinile', musical_instrument_store: 'Strumenti musicali',
  home_theater_systems_stores: 'Impianti per cinema in casa', video_and_video_game_rental: 'Noleggio film e videogiochi',
  // Transport, services and tourism
  bike_store: 'Negozio di biciclette', train_station: 'Stazione ferroviaria', taxi_service: 'Taxi',
  vehicle_dealer: 'Rivendita di veicoli', used_auto_dealer: 'Auto usate', auto_broker: 'Intermediazione auto',
  auto_leasing: 'Leasing auto', truck_dealer: 'Rivendita di autocarri', recreational_vehicle_dealer: 'Rivendita camper',
  motorsport_vehicle_dealer: 'Veicoli da competizione', trailer_dealer: 'Rivendita rimorchi', boat_dealer: 'Rivendita barche',
  forklift_dealer: 'Rivendita carrelli elevatori', junkyard: 'Demolizioni e recupero',
  professional_service: 'Servizi professionali', financial_service: 'Servizi finanziari', advertising_agency: 'Agenzia pubblicitaria',
  social_or_community_service: 'Servizi sociali', health_care: 'Assistenza sanitaria', printing_service: 'Servizi di stampa',
  building_contractor: 'Impresa edile', building_or_construction_service: 'Edilizia', metal_fabricator: 'Lavorazione metalli',
  carpenter: 'Falegname', furniture_reupholstery: 'Tappezzeria', electrical_supply_store: 'Materiale elettrico',
  door_sales_service: 'Rivendita porte', window_supplier: 'Serramenti', windows_installation: 'Installazione di serramenti',
  industrial_equipment_manufacturer: 'Produzione di attrezzature industriali', internet_cafe: 'Internet café',
  music_venue: 'Locale di musica dal vivo', nightlife_venue: 'Locale notturno', event_venue: 'Spazio per eventi',
  cooking_classes: 'Corsi di cucina', historic_site: 'Sito storico', lodging: 'Alloggio', holiday_rental_home: 'Casa vacanze',
  bed_and_breakfast: 'Bed and breakfast',
};

/** Labels written by the app are already Italian. */
export const APP_CATEGORY_LABELS: ReadonlySet<string> = new Set(['Fermata', 'Fermata GTT']);

/** Multi-value provider tags may contain both generic and specific categories. */
export function placeCategoryLabel(category?: string | null): string {
  const value = category?.trim();
  if (!value) return 'Luogo';
  if (APP_CATEGORY_LABELS.has(value)) return value;
  let family: string | undefined;
  let fallback = 'Luogo';
  for (const part of value.toLowerCase().split(/[;,|]/)) {
    const key = part.trim();
    if (Object.hasOwn(LABELS, key)) return LABELS[key]!;
    if (key.endsWith('_restaurant')) family ??= 'Ristorante';
    if (key.endsWith('_store') || key.endsWith('_shop')) family ??= 'Negozio';
    if (key.endsWith('_bar')) family ??= 'Bar';
    if (key.includes('_')) fallback = 'Attività';
  }
  return family ?? fallback;
}
