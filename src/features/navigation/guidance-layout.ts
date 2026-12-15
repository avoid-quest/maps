/**
 * Fixed guidance chrome geometry. Every banner row has a height that depends only on the font
 * scale, so no instruction, status or pause changes the banner height (and with it the camera
 * anchor). Text in the banner is capped at `MAX_FONT_SCALE`. These linear reserves are an upper
 * bound used until `BannerReserveProbe` measures the real heights (Android scales large text
 * non-linearly, so measured rows are usually smaller).
 */
export const MAX_FONT_SCALE = 2;

export interface BannerMetrics {
  /** Glyph box (dp). */
  glyph: number;
  /** Distance line: 42 sp heavy, line height 1.15. */
  firstRow: number;
  /** Street (28 dp lines) and action (24 dp): two street lines, or one street line plus the action. */
  lines: number;
  /** The "Poi …" tab joined below the banner (over the map, never part of the banner's height). */
  thenRow: number;
}

export function bannerMetrics(fontScale: number): BannerMetrics {
  const scale = Math.max(1, Math.min(MAX_FONT_SCALE, Number.isFinite(fontScale) ? fontScale : 1));
  return {
    glyph: Math.round(44 * Math.min(scale, 1.3)),
    firstRow: Math.ceil(42 * 1.15 * scale),
    lines: Math.ceil(Math.max(2 * 28, 28 + 24, 2 * 24) * scale),
    thenRow: Math.ceil(26 * scale),
  };
}

/**
 * Bottom strip: one row (summary, voice, overview, Interrompi) when the summary has room for
 * "arrivo stimato / senza traffico" and the remaining time and distance; otherwise the summary
 * takes a full row above the controls, so no label or number is truncated.
 */
export function stripLayout(width: number, fontScale: number): 'row' | 'stacked' {
  const scale = Math.max(1, Number.isFinite(fontScale) ? fontScale : 1);
  return width >= 410 * scale ? 'row' : 'stacked';
}

/** Bottom strip heights at font scale 1 (dp): remaining time, distance and arrival, then the controls. */
export const STRIP_ROW = 92;
export const STRIP_STACKED = 140;

/** Use the safe-area height. In a short window, preserve the current instruction and map.
 * The following turn still appears in the details and in the accessible banner label.
 */
export function roadGuidanceLayout(width: number, height: number, fontScale: number) {
  const scale = Math.max(1, Math.min(MAX_FONT_SCALE, fontScale));
  const side = width >= 600 && height < 500 ? Math.min(320, Math.floor(width / 2)) : 0;
  const panel = side || width;
  const stacked = stripLayout(panel, fontScale) === 'stacked';
  const strip = side ? 0 : (stacked ? STRIP_STACKED : STRIP_ROW) * scale;
  const rows = bannerMetrics(fontScale);
  const compact = height - strip - rows.firstRow - rows.lines - rows.thenRow - 20 < 160;
  return { side, stacked, compact, maxScale: compact ? 1.3 : MAX_FONT_SCALE, compactActions: panel < 320 * scale };
}

/** Transit keeps one readable instruction above the map and its confirmation in thumb reach.
 * Height excludes the system bars. On a short landscape screen the itinerary goes beside the map.
 */
export function transitFollowLayout(width: number, height: number, fontScale: number, arrived = false) {
  const scale = Math.max(1, Math.min(1.35, fontScale));
  const side = width >= 600 && height < 500 ? Math.min(400, Math.round(width * 0.49)) : 0;
  const header = Math.ceil(20 + (28 + 2 * 24) * scale);
  const preferred = arrived ? 100 + Math.ceil(82 * scale) : Math.round(height * 0.56);
  const bottom = side ? 0 : Math.max(0, Math.min(preferred, height - header - 120));
  return {
    side, header, bottom,
    progressInSheet: width - side < 395 * fontScale,
    compactActions: (side || width) < 390 * fontScale,
  };
}
