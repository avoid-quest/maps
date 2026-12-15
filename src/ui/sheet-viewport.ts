/** Keep the body inside the visible detent even during a drag. Gorhom lays
 * it out at the tallest detent and moves the whole sheet using a transform.
 * The handle is outside the body. The body reserves the footer separately. */
export const SHEET_HANDLE_HEIGHT = 20;

export function sheetBodyHeight(windowHeight: number, bottomInset: number, position: number) {
  'worklet';
  return Math.max(0, windowHeight - bottomInset - position - SHEET_HANDLE_HEIGHT);
}
