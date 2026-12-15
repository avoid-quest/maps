import { useCallback, useRef, useState, type RefObject } from 'react';
import { Keyboard } from 'react-native';
import { createFeatureContext } from './feature-context';
import { dismissesKeyboard, type SheetHeights, type SheetSnap } from './sheet-model';
import { createTaskHistory, lockContent, type TaskPage } from './task-history';
import { useTaskTransitions, type TaskModel } from './useTaskModel';
import type { MapCamera } from '../map/useMapCamera';
import { settleSection, type SheetPosition } from '../../ui/sheet-position';

type BoardSection = 'lines' | 'alerts';

export interface SheetState {
  /** A height the user chose by dragging or the expand control; null rests at the task's default. */
  requested: SheetSnap | null;
  /**
   * Records a height reached by gesture or chosen with the explicit controls. Only `explicit`
   * requests (the header control) dismiss the keyboard when expanding to full.
   */
  request(snap: SheetSnap, options?: { explicit?: boolean }): void;
  /** Returns to the task's resting height. */
  collapse(): void;
  /** The heights currently laid out (set by the shell), for Back decisions outside rendering. */
  heights: RefObject<SheetHeights | null>;
  scroll: SheetPosition;
  pages(): readonly TaskPage[];
  /** Expand the sheet and expose the main results below the form. */
  revealSection(): void;
  /** Reveal a particular row inside the mounted results. */
  revealItem(...path: string[]): void;
  /** Temporary controls at the top of a stop board. Back restores its previous height. */
  inspectBoard(section: BoardSection): void;
  boardSection?: BoardSection;
  /** Back from an inline detail restores the previous map height. */
  inspectingItem: boolean;
}

/** A new task rests at its default. Back restores the page underneath synchronously. */
export function useSheetState(tasks: TaskModel, camera: MapCamera, restored?: readonly TaskPage[]): SheetState {
  const [history] = useState(() => createTaskHistory(tasks.state, restored));
  const [requested, setRequested] = useState<SheetSnap | null>(history.current().snap);
  const [itemReturn, setItemReturn] = useState<{ page: TaskPage; snap: SheetSnap | null; boardSection?: BoardSection } | null>(null);
  useTaskTransitions(tasks, (_previous, next) => {
    if (itemReturn?.boardSection) itemReturn.page.scroll.current = 0;
    setItemReturn(null);
    const view = history.move(next, camera.bookmark());
    if (view) camera.restoreView(view);
    setRequested(history.current().snap);
  });
  const collapse = useCallback(() => {
    const page = history.current();
    lockContent(page);
    page.snap = itemReturn?.page === page ? itemReturn.snap : null;
    setItemReturn(null);
    setRequested(page.snap);
  }, [history, itemReturn]);
  const request = useCallback((snap: SheetSnap, options?: { explicit?: boolean }) => {
    // Side effect outside the updater: React may run updaters during render, or twice in StrictMode.
    const page = history.current();
    if (snap !== 'full') { lockContent(page); setItemReturn(null); }
    if (dismissesKeyboard(page.snap, snap, options?.explicit ?? false)) Keyboard.dismiss();
    page.snap = snap;
    setRequested(snap);
  }, [history]);
  const heights = useRef<SheetHeights | null>(null);
  const owner = history.current();
  const revealItem = useCallback((...path: string[]) => {
    const page = history.current();
    if (page !== owner) return; // A native marker tap can arrive after Back, before the next render.
    if (!path.length) setItemReturn(null);
    else if (page.snap !== 'full') setItemReturn({ page, snap: page.snap });
    page.scroll.reveal = path.length ? { path } : true;
    if (page.snap !== 'full') request('full');
    settleSection(page.scroll);
  }, [history, owner, request]);
  const revealSection = useCallback(() => revealItem(), [revealItem]);
  const inspectBoard = useCallback((boardSection: BoardSection) => {
    const page = history.current();
    if (page !== owner || !(page.key.startsWith('stop:') || page.key.startsWith('journeyStop:'))) return;
    // The filter and alerts share a return point. Even on a board already at
    // full height, Back should close these controls before leaving the board.
    setItemReturn({ page, snap: page.snap, boardSection });
    lockContent(page);
    // This temporary height isn't a new preference for the underlying board.
    setRequested('full');
  }, [history, owner]);
  // Android restores the board without its temporary controls. An offset into
  // line chips or alerts would otherwise land on unrelated departures.
  const pages = () => itemReturn?.boardSection
    ? history.pages().map(page => page === itemReturn.page ? { ...page, scroll: { current: 0 } } : page)
    : history.pages();
  const inspectingItem = itemReturn?.page === owner;
  return {
    requested, request, collapse, heights, scroll: owner.scroll, pages,
    revealSection, revealItem, inspectingItem, inspectBoard, boardSection: inspectingItem ? itemReturn.boardSection : undefined,
  };
}

export const [SheetProvider, useSheet] = createFeatureContext<SheetState>('Sheet');
