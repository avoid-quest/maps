import { dialNumber, webAddress } from '../../services/place-contacts';

export const LINK_FAILURE = 'Impossibile aprire questo collegamento.';

/** Android receives a single number or a web address with an explicit scheme. */
export function normalizeExternalLink(url: string): string | undefined {
  if (typeof url !== 'string') return;
  if (/^ *tel:/i.test(url)) {
    const number = dialNumber(url.replace(/^ *tel:/i, ''));
    return number && `tel:${number}`;
  }
  const website = webAddress(url);
  if (!website) return;
  return /^https?:\/\//i.test(website)
    ? website.replace(/^https?:/i, scheme => scheme.toLowerCase())
    : `https://${website}`;
}

/** Only web and telephone links leave the app; anything else is reported, never silently ignored. */
export async function openExternalLink(rawUrl: string, open: (url: string) => Promise<unknown>, report: (message: string) => void) {
  const url = normalizeExternalLink(rawUrl);
  if (!url) { report(LINK_FAILURE); return; }
  try {
    await open(url);
  } catch {
    report(LINK_FAILURE);
  }
}

export const GEO_HANDOFF_FAILURE = 'Nessun’altra app può aprire questo luogo.';

/**
 * An Android `geo:` URI for the system chooser: `geo:lat,lon?q=lat,lon(Name)`. Organic Maps reads the
 * coordinates and the percent-encoded label from `q` (its geo URL parser tests cover this form); other
 * map apps read at least the coordinates. Parentheses in the name would end the label, so they become spaces.
 */
export function geoUri(place: { name: string; coordinate: { latitude: number; longitude: number } }): string {
  const lat = place.coordinate.latitude.toFixed(6);
  const lon = place.coordinate.longitude.toFixed(6);
  const label = encodeURIComponent(place.name.replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim());
  return `geo:${lat},${lon}?q=${lat},${lon}${label ? `(${label})` : ''}`;
}

/** Hands one place to another app on this device; nothing is sent to any service by this app. */
export async function openInOtherApp(place: Parameters<typeof geoUri>[0], open: (url: string) => Promise<unknown>, report: (message: string) => void) {
  try {
    await open(geoUri(place));
  } catch {
    report(GEO_HANDOFF_FAILURE);
  }
}
