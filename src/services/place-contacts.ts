// React Native's URL implementation accepts malformed authorities. Parse the
// small subset we hand to Android identically on Hermes, Bun and the web.
const unsafeText = /[\\\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ud800-\udfff]/u;
const tracking = new Set([
  'y_source', 'gclid', 'gclsrc', 'dclid', 'fbclid', 'msclkid', 'gbraid', 'wbraid', 'ttclid', 'srsltid',
  'igshid', 'igsh', 'igsi', 'mc_cid', 'mc_eid', '_ga', '_gl', '_trksid', 'rtwwwap_aff', 'xtfrom',
]);

/** Strip campaign and click IDs without re-encoding store IDs, search terms or map fragments. */
function cleanQuery(url: string, host: string) {
  const hash = url.indexOf('#');
  const base = hash === -1 ? url : url.slice(0, hash);
  const start = base.indexOf('?');
  if (start === -1) return url;
  // Some generated store links start the campaign with a second '?'.
  const query = base.slice(start + 1).replace(/\?(?=(?:utm|mtm|pk)_)/gi, '&');
  const kept = query.split('&').filter(pair => {
    const key = decodeURIComponent(pair.split('=', 1)[0]!).toLowerCase();
    if (!pair || tracking.has(key) || /^(?:(?:utm|mtm)_|pk_(?:campaign|source|medium|keyword|kwd|content|cid)$)/.test(key)) return false;
    if (/^(?:source=(?:yext|copy_link)|cid=yext_|cid=aos-.*-seo-|src=(?:gmb_|pagina_google_)|ref=(?:page_internal|fb$))/i.test(pair)) return false;
    // Sharing parameters may identify the original person who shared a link.
    if (/(^|\.)ebay\.(it|com)$/.test(host)) return !/^(?:mkcid|mkevt|mkrid|ssspo|sssrc|ssuid|widget_ver|media)$/.test(key);
    if (/(^|\.)tiktok\.com$/.test(host)) return key !== '_r' && key !== '_t';
    if (/(^|\.)facebook\.com$/.test(host)) return !/^(?:ref|fref|mt_nav|modal|_rdr)$/.test(key);
    if (/(^|\.)google\.(it|com)$/.test(host)) return !/^(?:sourceurl|authuser|ved|ei|gei|opi|g_st)$/.test(key);
    return true;
  }).join('&');
  return base.slice(0, start) + (kept ? '?' + kept : '') + url.slice(base.length);
}

/** A public web address, retaining the supplied spelling of bare domains in saved places. */
export function webAddress(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4096) return;
  const url = value.replace(/^ +| +$/g, '');
  if (/[\s<>"`]/.test(url)) return;
  const parts = /^(?:https?:\/\/)?([a-z0-9.-]+)(?::(\d{1,5}))?(?:[/?#].*)?$/i.exec(url);
  if (!parts || (parts[2] && (Number(parts[2]) === 0 || Number(parts[2]) > 65535))) return;
  const host = parts[1]!.toLowerCase();
  if (host.length > 253 || !/\.[a-z]{2,63}$/.test(host) || /(?:^|\.)(?:local|localhost|internal|onion|invalid|home\.arpa)$/.test(host)
    || host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return;
  try {
    const decoded = decodeURIComponent(url);
    if (unsafeText.test(decoded)) return;
    for (const character of decoded) if (character.charCodeAt(0) < 32) return;
    return cleanQuery(url, host);
  } catch { return; } // Malformed percent escape.
}

/** Exclude retired profiles, app installs, search results and tracking redirects
 * in place data. Never follow a redirect to guess the business's actual site. */
export function placeWebsite(value: unknown): string | undefined {
  const website = webAddress(value);
  if (!website) return;
  const domain = website.replace(/^https?:\/\//i, '').toLowerCase();
  const host = domain.split(/[/:?#]/, 1)[0]!;
  if (/(?:^|\.)(?:business\.site|plus\.google\.com|play\.google\.com|apps\.apple\.com|onelink\.to|bit\.ly|tinyurl\.com|l\.facebook\.com)$/.test(host)
    || /^(?:www\.)?(?:google\.(?:it|com)|bing\.com)(?:\/(?:images\/)?(?:search|url)?)?(?:[?#]|$)/.test(domain)
    || /\.(?:jpe?g|png|gif|webp|svg|apk|exe)(?:[?#]|$)/.test(domain)
    || /https?:\/\//.test(domain.split(/[?#]/, 1)[0]!)
    || /[?&](?:affiliatecode=|(?:url|trg|redirect(?:_uri)?|target|destination)=(?:[a-z][a-z0-9+.-]*:|\/\/))/i.test(decodeURIComponent(website))) return;
  return website;
}

/** A web link may take the user straight into an installed messaging or maps app. */
export function websiteAction(website: string): string {
  const address = website.replace(/^https?:\/\//i, '').toLowerCase();
  if (/^(?:wa\.me|(?:[a-z]+\.)?whatsapp\.com)\//.test(address)) return 'WhatsApp';
  if (/^t\.me\//.test(address)) return 'Telegram';
  if (/^(?:maps\.app\.goo\.gl\/|(?:maps|www)\.google\.(?:com|it)\/maps\b|goo\.gl\/maps\/)/.test(address)) return 'Google Maps';
  return 'Sito web';
}

const compactPhone = (value: string) => value.replace(/[(). /-]/g, '');

/** Preserve human formatting, including Italy's significant leading zero. Never
 * turn a list of numbers, extension, pause or service code into a single call. */
export function placePhone(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 48) return;
  const phone = value.replace(/^ +| +$/g, '');
  if (!/^\+?[\d(][\d(). /-]*\d$/.test(phone) || (/[()]/.test(phone) && !/^\+?[\d ]*\(\d{1,5}\)[\d ./-]+$/.test(phone))) return;
  const digits = compactPhone(phone);
  // A slash is used after a local area code, but also between two separate numbers.
  if (phone.includes('/') && !/^(?:(?:\+|00)?39)?0[1-9]\d{0,2}\/\d+$/.test(phone.replace(/[(). -]/g, ''))) return;
  const international = /^(?:\+|00)/.test(digits);
  const bareCode = !international && /^39\d{9,11}$/.test(digits);
  if (international && !/^(?:\+|00)39/.test(digits)) {
    return /^(?:\+|00)[1-9]\d{7,14}$/.test(digits) ? phone : undefined;
  }
  // Some records omit '+' from the country code. A 9- or 10-digit mobile
  // starting in 39 already is a national number, including the reviewed override.
  const national = bareCode ? digits.slice(2) : digits.replace(/^(?:\+|00)39/, '');
  if (!/^(?:0[1-9]\d{4,9}|[35]\d{8,9}|8\d{5,9}|199\d{6}|11\d{7,8})$/.test(national)) return;
  return bareCode ? '+' + phone : phone;
}

/** A plausible number may still be a placeholder or lack the zero of Turin's
 * 011 prefix. Leave it unavailable for calling instead of inventing digits. */
export function dialNumber(value: unknown): string | undefined {
  const phone = placePhone(value);
  if (!phone) return;
  const number = compactPhone(phone).replace(/^00/, '+');
  if (/^(?:\+39)?11\d{7,8}$/.test(number) || /(\d)\1{5,}$/.test(number)) return;
  return number;
}

export function dialNote(number: string): string | undefined {
  if (/^\+(?!39)/.test(number)) return 'Numero internazionale. Controlla la tariffa.';
  if (/^(?:\+39)?(?:199|89)/.test(number)) return 'Numero a pagamento. Controlla la tariffa.';
}
