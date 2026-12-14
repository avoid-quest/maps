import type { ReactNode } from "react";
import { ActivityIndicator } from "react-native";
import { useThemeColors } from "../theme/ThemeProvider";
import { buttonColors, type ButtonVariant } from "./control-styles";
import { Icon, type IconName } from "./Icon";
import { PressableSurface } from "./PressableSurface";
import { Text } from "./Text";

export type { ButtonVariant };

/**
 * One action per intent: `primary` is the brand pill (white on black, black on white), `secondary`
 * an outlined pill (1 dp, at least 3:1 against the sheet), `quiet` a text action inside content. Always at least 48 dp tall. Colours are
 * on a surface separate from the ripple so a live theme switch repaints them (see PressableSurface).
 */
export function Button({ children, icon, onPress, variant = "primary", compact = false, wide = false, disabled = false, loading = false, accessibilityLabel, accessibilityHint, role = "button" }: {
  children: ReactNode;
  icon?: IconName;
  onPress: () => void;
  variant?: ButtonVariant;
  /** Smaller insets for narrow action rows. The touch target stays at least 48 dp high. */
  compact?: boolean;
  /** Anchor the icon at the start and center the label in the full remaining width. */
  wide?: boolean;
  disabled?: boolean;
  loading?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  /** `link` for actions that leave the app, such as opening an alert's web page. */
  role?: "button" | "link";
}) {
  const colors = useThemeColors();
  const tone = buttonColors(colors, variant);
  const inactive = disabled || loading;
  return (
    <PressableSurface
      surfaceStyle={{ backgroundColor: tone.backgroundColor, borderColor: tone.borderColor, borderWidth: variant === "secondary" ? 1 : 0, opacity: disabled ? 0.4 : 1 }}
      className="rounded-full"
      contentClassName={`min-h-12 flex-row items-center justify-center gap-2 ${variant === "quiet" || compact ? "px-2" : "px-5"} py-2.5`}
      rippleColor={`${tone.foreground}26`}
      accessibilityRole={role}
      // With only implicit text, Android can retain "busy" as the entire
      // description after a loading action becomes available again.
      accessibilityLabel={accessibilityLabel ?? (typeof children === "string" ? children : undefined)}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: inactive, busy: loading }}
      disabled={inactive}
      onPress={onPress}
    >
      {loading ? <ActivityIndicator color={tone.foreground} /> : icon ? <Icon name={icon} size={20} color={tone.foreground} /> : null}
      <Text style={{ color: tone.foreground }} className={`shrink text-center font-semibold ${wide ? "grow" : ""} ${compact ? "text-sm" : "text-base"}`}>{children}</Text>
    </PressableSurface>
  );
}
