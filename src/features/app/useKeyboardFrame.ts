import { useEffect, useState } from 'react';
import { Keyboard, Platform, type KeyboardEvent } from 'react-native';
import { usableHeightAboveKeyboard } from './keyboard-frame';

const OPENING_GRACE_MS = 1200;

export function useKeyboardFrame(windowHeight: number, insets: { top: number; bottom: number }) {
  // React Native Web does not expose keyboard metrics.
  const [keyboard, setKeyboard] = useState(() => Keyboard.metrics?.());
  // Android reports keyboardDidShow after the animation. Show the editor
  // immediately, but Back during startup or a hardware keyboard can leave
  // focus in the field with no IME events. Expire only this focus attempt.
  const [opening, setOpening] = useState<symbol>();
  useEffect(() => {
    if (!opening) return;
    const timer = setTimeout(() => setOpening(current => current === opening ? undefined : current), OPENING_GRACE_MS);
    return () => clearTimeout(timer);
  }, [opening]);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (event: KeyboardEvent) => {
      setKeyboard(event.endCoordinates);
      setOpening(undefined);
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      setKeyboard(undefined);
      setOpening(undefined);
    });
    return () => { show.remove(); hide.remove(); };
  }, []);
  return {
    height: usableHeightAboveKeyboard(windowHeight, insets, keyboard),
    visible: (keyboard?.height ?? 0) > 0,
    opening: !!opening,
    begin: () => { if (Platform.OS === 'android' && !Keyboard.isVisible()) setOpening(Symbol()); },
    end: () => setOpening(undefined),
  };
}
