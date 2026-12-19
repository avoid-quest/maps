/**
 * Map-symbol artwork rendered by scripts/render-map-icons.mjs on a 32 dp canvas whose centre is
 * the map position. Own places (saved, home, work) are ink discs; public things are edge-coloured
 * discs with an ink outline; `speed` is an empty sign ring for the limit drawn as map text.
 */
export const MAP_ICONS: Record<string, number> = {
  'saved-light': require('../../../assets/map/saved-light.png'),
  'saved-dark': require('../../../assets/map/saved-dark.png'),
  'home-light': require('../../../assets/map/home-light.png'),
  'home-dark': require('../../../assets/map/home-dark.png'),
  'work-light': require('../../../assets/map/work-light.png'),
  'work-dark': require('../../../assets/map/work-dark.png'),
  'water-light': require('../../../assets/map/water-light.png'),
  'water-dark': require('../../../assets/map/water-dark.png'),
  'toilets-light': require('../../../assets/map/toilets-light.png'),
  'toilets-dark': require('../../../assets/map/toilets-dark.png'),
  'camera-light': require('../../../assets/map/camera-light.png'),
  'camera-dark': require('../../../assets/map/camera-dark.png'),
  'plate-light': require('../../../assets/map/plate-light.png'),
  'plate-dark': require('../../../assets/map/plate-dark.png'),
  'speed-light': require('../../../assets/map/speed-light.png'),
  'speed-dark': require('../../../assets/map/speed-dark.png'),
  'redlight-light': require('../../../assets/map/redlight-light.png'),
  'redlight-dark': require('../../../assets/map/redlight-dark.png'),
  'parking-light': require('../../../assets/map/parking-light.png'),
  'parking-dark': require('../../../assets/map/parking-dark.png'),
  'police-light': require('../../../assets/map/police-light.png'),
  'police-dark': require('../../../assets/map/police-dark.png'),
  'military-light': require('../../../assets/map/military-light.png'),
  'military-dark': require('../../../assets/map/military-dark.png'),
  'prison-light': require('../../../assets/map/prison-light.png'),
  'prison-dark': require('../../../assets/map/prison-dark.png'),
};
