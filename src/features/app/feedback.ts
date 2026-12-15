import { useCallback, useRef, useState } from 'react';
import { Linking } from 'react-native';
import { openOtherMap } from '../../platform/geo-links';
import { GEO_HANDOFF_FAILURE, LINK_FAILURE, openExternalLink, openInOtherApp } from './external-link';
import type { Place } from '../../domain/types';
import { createFeatureContext } from './feature-context';
import { detailKey } from './task-model';
import { useTaskTransitions, type TaskModel } from './useTaskModel';

export interface AppFeedback {
  /** The latest app-level failure, separate from location status. */
  message: string;
  report(message: string): void;
  dismiss(): void;
  /** Opens web and telephone links only, reporting failures in Italian. */
  openLink(url: string): Promise<void>;
  /** Offers a place to the other map apps on the device through Android's geo: intent. */
  openInOtherApp(place: Pick<Place, 'name' | 'coordinate'>): Promise<void>;
}

const clearLinkError = (message: string) => message === LINK_FAILURE || message === GEO_HANDOFF_FAILURE ? '' : message;

export function useAppFeedback(tasks: TaskModel): AppFeedback {
  const [message, setMessage] = useState('');
  const request = useRef(0);
  const report = useCallback((value: string) => { request.current++; setMessage(value); }, []);
  const dismiss = useCallback(() => report(''), [report]);
  // Neither a visible failure nor a late chooser rejection belongs on the next place.
  useTaskTransitions(tasks, (previous, next) => {
    if (detailKey(previous) === detailKey(next)) return;
    request.current++;
    setMessage(clearLinkError);
  });
  const linkFeedback = useCallback(() => {
    const id = ++request.current;
    setMessage(clearLinkError);
    return (failure: string) => { if (request.current === id) setMessage(failure); };
  }, []);
  const openLink = useCallback((url: string) => openExternalLink(url, target => Linking.openURL(target), linkFeedback()), [linkFeedback]);
  const handOff = useCallback((place: Pick<Place, 'name' | 'coordinate'>) => openInOtherApp(place, openOtherMap, linkFeedback()), [linkFeedback]);
  return { message, report, dismiss, openLink, openInOtherApp: handOff };
}

export const [FeedbackProvider, useFeedback] = createFeatureContext<AppFeedback>('Feedback');
