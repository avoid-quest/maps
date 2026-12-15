import type { SearchResult } from '../../domain/types';
import type { PreparedPlaceSearch } from '../../services/search';

export interface PlaceResponse {
  search: PreparedPlaceSearch;
  result: SearchResult;
  error: string;
  refreshing: boolean;
}

/**
 * One pending lookup per field. Submit flushes the typing delay but never restarts a request in
 * flight. Covering the list cancels work, while Back can reuse a finished response unchanged.
 */
export function createPlaceRequests(publish: (response: PlaceResponse) => void) {
  let response: PlaceResponse | undefined;
  let pending: { search: PreparedPlaceSearch; cancel(): void; submit(): void } | undefined;

  function suspend() {
    pending?.cancel();
    pending = undefined;
  }
  function request(search: PreparedPlaceSearch, retry = false) {
    if (pending?.search === search) {
      if (retry) pending.submit();
      return;
    }
    suspend();
    const { online } = search;
    if (!online) { response = undefined; return; }
    const previous = response?.search === search ? response : undefined;
    if (previous && !previous.refreshing && !retry) return;
    const controller = new AbortController();
    const result = previous?.result ?? search.local;
    response = { search, result, error: '', refreshing: true };
    publish(response);

    function complete(next: SearchResult, error: string) {
      if (controller.signal.aborted) return;
      pending = undefined;
      response = { search, result: next, error, refreshing: false };
      publish(response);
    }
    const submit = () => {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
      void online(controller.signal).then(
        next => complete(next, ''),
        failure => complete(result, failure instanceof Error ? failure.message : 'Ricerca non disponibile.'),
      );
    };
    let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(submit, 450);
    pending = { search, submit, cancel: () => { clearTimeout(timer); controller.abort(); } };
    if (retry) submit();
  }
  function submit(expected?: PreparedPlaceSearch) {
    if (!expected || expected === pending?.search) pending?.submit();
  }
  return { suspend, request, submit };
}
