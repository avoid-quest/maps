/** Expanded sheets scroll freely. At a locked height an action whose
 * centre is behind the footer is only reachable by expanding the card. */
export function plannerSectionVisible(bodyHeight: number, offset: number) {
  return bodyHeight === Infinity || offset + 24 <= bodyHeight;
}

/** Only move if the newly opened time controls would be behind the footer.
 * When the form is taller than the viewport keep its heading in reach. */
export function timeFormOffset(top: number, height: number, viewport: number, current: number) {
  const needed = top + height + 8 - viewport;
  // Keep the 56 dp mode row and its 12 dp gap, or scroll past it entirely.
  const target = top - needed < 68 ? top - 8 : needed;
  return needed > current && target > current ? target : undefined;
}

/** Rest between rows instead of cutting through the next target. Leave the
 * map usable for a manual origin, and keep the detent stable while routing. */
export function plannerHalfHeight(minimum: number, available: number, transit: boolean, choosingOrigin: boolean) {
  if (!transit && choosingOrigin) return minimum;
  // Gap, outlined 48 dp button and clearance above the summary.
  const withAction = minimum + 64;
  const mapRoom = transit ? 180 : Math.max(180, available * 0.45);
  return withAction + 8 + mapRoom <= available ? withAction : minimum;
}

/** The equal-width icon tabs need room for "A piedi" in every cell.
 * When they no longer fit, let the four labels share space by their text width. */
export function modeLayout(width: number, fontScale: number) {
  const scale = Math.max(1, Math.min(2, fontScale));
  if (width >= 104 + 4 * 48 * scale) return 'icons';
  return width >= 64 + 146 * scale ? 'labels' : 'small-labels';
}

/** Keep the mode switches above the pinned footer, including on 360 dp phones. */
export function plannerLayout(width: number, fontScale: number, transit: boolean, manualOrigin = false, choosingOrigin = false) {
  const scale = Math.max(1, Math.min(2, fontScale));
  const stacked = manualOrigin || transit || width < 360 * scale;
  const verticalSummary = width < 310 * scale;
  // A manual road start can use two lines, with a single-line summary above.
  // Swapping endpoints must not raise the footer over the lower map marker.
  const footer = choosingOrigin ? Math.round(72 + 32 * (scale - 1))
    : stacked ? Math.round(112 + 36 * (scale - 1)) : 72;
  // The compact card contains just the handle, title and actions. Avoid
  // cutting the first endpoint in half when showing the entire route.
  const peekHeight = 20 + Math.max(56, Math.ceil(26 * scale) + 8) + 1 + footer;
  // Two 48 dp fields and their borders, gaps, and one 48 dp mode row with
  // track padding. Scaling the text needn't multiply the empty space too.
  const modes = modeLayout(width, scale) === 'icons' ? Math.max(56, Math.ceil(32 + 20 * scale)) : 56;
  const minimumHalf = peekHeight + 8 + 99 + 12 + modes + 4;
  return { stacked, footer, minimumHalf, manualOrigin, peekHeight, verticalSummary };
}

/** Once a clock column would leave too little room for a stop name, put the clock above it. */
export function timelineColumn(width: number, fontScale: number) {
  const clock = Math.ceil(52 * Math.max(1, fontScale));
  return width - 90 - clock < 145 * fontScale ? 0 : clock;
}
