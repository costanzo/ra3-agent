import { useEffect, useRef, useState } from 'react';
import type {
  CommandEntry,
  CommandHistoryChange,
  CommandHistoryPage,
  CommandHistoryQuery,
  CommandSource,
  CommandState,
} from '../../command-history';

type EntryChange = Extract<CommandHistoryChange, { type: 'entry' }>;

interface HistoryView {
  page: CommandHistoryPage | null;
  loading: boolean;
  error: boolean;
}

function applyEntry(page: CommandHistoryPage, change: EntryChange, query: CommandHistoryQuery): CommandHistoryPage {
  const { entry, revision } = change;
  if (entry.matchId !== page.matchId || revision <= page.revision) return page;
  const matches = (!query.source || entry.source === query.source) && (!query.state || entry.state === query.state);
  const entries = page.entries.filter(current => current.id !== entry.id);
  if (matches && (page.nextBeforeId === null || entry.id >= page.nextBeforeId)) {
    const index = entries.findIndex(current => current.id < entry.id);
    entries.splice(index < 0 ? entries.length : index, 0, entry);
  }
  return { ...page, revision, entries };
}

const initialView: HistoryView = { page: null, loading: true, error: false };
const noEntries: readonly CommandEntry[] = [];

export function useCommandHistory(source?: CommandSource, state?: CommandState, limit?: number) {
  const [view, setView] = useState(initialView);
  const load = useRef<(older?: boolean) => void>(() => {});

  useEffect(() => {
    const api = window.ra3;
    if (!api) return;
    const query = { source, state };
    let current: HistoryView = initialView;
    let generation = 0;
    let buffered: EntryChange[] | null = null;

    function commit(next: HistoryView) {
      if (limit && next.page && next.page.entries.length > limit) {
        next = { ...next, page: { ...next.page, entries: next.page.entries.slice(0, limit) } };
      }
      current = next;
      setView(next);
    }

    async function request(older = false) {
      const before = current.page;
      if (older && (current.loading || !before?.nextBeforeId)) return;
      const requestId = ++generation;
      buffered = [];
      commit({ ...current, loading: true, error: false });
      try {
        const page = await api.getCommandHistory(
          older && before?.matchId
            ? { ...query, matchId: before.matchId, beforeId: before.nextBeforeId ?? undefined }
            : query,
        );
        if (!buffered || requestId !== generation) return;
        if (older && page.matchId !== before?.matchId) {
          void request();
          return;
        }
        let merged = page;
        if (older && current.page) {
          const ids = new Set(page.entries.map(entry => entry.id));
          merged = {
            ...page,
            active: current.page.active,
            entries: [...current.page.entries.filter(entry => !ids.has(entry.id)), ...page.entries],
          };
        }
        for (const event of buffered) merged = applyEntry(merged, event, query);
        buffered = null;
        commit({ page: merged, loading: false, error: false });
      } catch {
        if (requestId !== generation) return;
        buffered = null;
        commit({ ...current, loading: false, error: true });
      }
    }

    const unsubscribe = api.onCommandHistoryChanged(change => {
      if (change.type === 'match') {
        if (current.page?.matchId === change.matchId && !current.loading) {
          commit({ ...current, page: { ...current.page, active: change.active, revision: change.revision } });
        } else {
          if (current.page?.matchId !== change.matchId) commit(initialView);
          void request();
        }
        return;
      }
      buffered?.push(change);
      if (!current.page) return;
      const page = applyEntry(current.page, change, query);
      if (page !== current.page) commit({ ...current, page });
    });
    load.current = older => {
      void request(older);
    };
    commit(initialView);
    void request();

    return () => {
      unsubscribe();
      generation++;
      buffered = null;
      load.current = () => {};
    };
  }, [source, state, limit]);

  return {
    ...view,
    entries: view.page?.entries ?? noEntries,
    loadOlder: () => load.current(true),
    retry: () => load.current(!!view.page?.nextBeforeId),
  };
}
