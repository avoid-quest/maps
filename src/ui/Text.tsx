import { Children, createContext, useContext, useMemo, type ReactNode } from "react";
import { Platform, Text as NativeText, useWindowDimensions, type TextProps } from "react-native";
import { numberParts, numericRuns } from "./numeric-runs";

const defaultSpacing = { body: undefined, display: -0.04 };
const Spacing = createContext<{ body?: { letterSpacing: number }; display: number }>(defaultSpacing);

/**
 * Android scales tracking in sp too. Ease the tight headline spacing and give
 * large body text a little more room. Updating a real text metric also lets
 * Fabric 0.81 remeasure existing labels and inputs after a font-scale change.
 * One Dimensions listener serves all labels. Keyboard resizes keep the same value.
 */
export function TextScaleProvider({ children }: { children: ReactNode }) {
  const { fontScale } = useWindowDimensions();
  const spacing = useMemo(() => Platform.OS === "android" ? {
    body: { letterSpacing: (fontScale - 1) * 0.15 },
    display: defaultSpacing.display / fontScale,
  } : defaultSpacing, [fontScale]);
  return <Spacing.Provider value={spacing}>{children}</Spacing.Provider>;
}

function useBodySpacing() {
  return useContext(Spacing).body;
}

// Leave a quarter-pixel of extra room between editable glyphs. Refreshing the
// input's spacing on a display-size change also remeasures the Android cursor.
export function useInputSpacing(density: number) {
  const spacing = useBodySpacing();
  return spacing && { letterSpacing: spacing.letterSpacing + 0.25 / density };
}

const explicitFamily = /(^|\s)font-(sans|mono|display)(\s|$)/;

/**
 * Text in the brand face. React Native has no inherited default font, so every string goes through
 * this component: Geist Sans unless the class names Geist Mono (`font-mono`, numbers and codes) or
 * Mona Sans (`font-display`, large titles and departure minutes). Font scaling stays enabled.
 */
export function Text({ className, style, ...props }: TextProps & { className?: string }) {
  const spacing = useBodySpacing();
  return <NativeText className={explicitFamily.test(className ?? "") ? className : `font-sans ${className ?? ""}`} style={[spacing, style]} {...props} />;
}

/**
 * Times, minutes, distances, stop codes and accuracy: digits in Geist Mono with tabular figures;
 * spaces, colons, units and the decimal/thousands separator glyph in Geist Sans so "64 m", "23:33"
 * and "4,2 km" stay tight (see numeric-runs.ts).
 */
export function Num({ className, style, children, ...props }: TextProps & { className?: string }) {
  const spacing = useBodySpacing();
  // Keys combine the child and run positions so several string children never collide.
  const parts = Children.toArray(children).flatMap((child, childIndex): ReactNode[] => typeof child === "string" || typeof child === "number"
    ? numericRuns(String(child)).flatMap((run, index): ReactNode[] => !run.numeric ? [<NativeText key={`${childIndex}:${index}`} className="font-sans">{run.text}</NativeText>]
      : numberParts(run.text).map((part, partIndex) => part.separator ? <NativeText key={`${childIndex}:${index}:${partIndex}`} className="font-sans">{part.text}</NativeText> : part.text))
    : [child]);
  return <NativeText className={explicitFamily.test(className ?? "") ? className : `font-mono ${className ?? ""}`} style={[spacing, { fontVariant: ["tabular-nums"] }, style]} {...props}>{parts}</NativeText>;
}

/** Large display text in Mona Sans, with tighter spacing at normal sizes. */
export function Display({ className, style, size = 22, ...props }: TextProps & { className?: string; size?: number }) {
  const spacing = useContext(Spacing);
  return <NativeText className={`font-display font-extrabold ${className ?? ""}`} style={[{ fontSize: size, lineHeight: Math.round(size * 1.15), letterSpacing: spacing.display * size, fontVariant: ["tabular-nums"] }, style]} {...props} />;
}
