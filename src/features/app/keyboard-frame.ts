/** Keep the map behind an IME stable without retaining an old split-screen or browser height. */
export function mapWindowSize(previous: { width: number; height: number }, width: number, height: number, keyboardVisible: boolean) {
  return keyboardVisible && width === previous.width && height < previous.height ? previous : { width, height };
}

/** Android edge-to-edge windows can stay full height while the IME covers the lower half. */
export function usableHeightAboveKeyboard(
  windowHeight: number, insets: { top: number; bottom: number },
  keyboard: { height: number; screenY: number } | undefined,
): number {
  const safeHeight = Math.max(0, windowHeight - insets.top - insets.bottom);
  // screenY is absolute. Subtracting the IME height again would crop an already-resized window.
  if (!keyboard || keyboard.height <= 0 || keyboard.screenY <= insets.top) return safeHeight;
  return Math.min(safeHeight, keyboard.screenY - insets.top);
}
