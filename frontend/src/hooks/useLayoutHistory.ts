import { useCallback, useEffect, useState } from 'react';
import type { RackLayoutResponse } from '../types/planogram';

const MAX_HISTORY_STATES = 25;

interface HistoryState {
  past: RackLayoutResponse[];
  present: RackLayoutResponse | null;
  future: RackLayoutResponse[];
  baseline: RackLayoutResponse | null;
}

const EMPTY_HISTORY: HistoryState = {
  past: [],
  present: null,
  future: [],
  baseline: null
};

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

/**
 * Manages client-side draft edits with a bounded 25-state Undo/Redo stack
 * and Ctrl+Z / Ctrl+Y keyboard shortcuts when Planogram Design Mode is active.
 */
export function useLayoutHistory(shortcutsEnabled: boolean) {
  const [history, setHistory] = useState<HistoryState>(EMPTY_HISTORY);

  const resetFromServer = useCallback((layout: RackLayoutResponse | null) => {
    setHistory({
      past: [],
      present: layout,
      future: [],
      baseline: layout
    });
  }, []);

  const pushDraft = useCallback(
    (updater: (current: RackLayoutResponse) => RackLayoutResponse) => {
      setHistory((prev) => {
        if (!prev.present) {
          return prev;
        }
        const next = updater(prev.present);
        if (next === prev.present) {
          return prev;
        }
        const nextPast = [...prev.past, prev.present].slice(
          -MAX_HISTORY_STATES
        );
        return {
          ...prev,
          past: nextPast,
          present: next,
          future: []
        };
      });
    },
    []
  );

  const undo = useCallback(() => {
    setHistory((prev) => {
      if (prev.past.length === 0 || !prev.present) {
        return prev;
      }
      const previous = prev.past[prev.past.length - 1];
      return {
        ...prev,
        past: prev.past.slice(0, -1),
        present: previous,
        future: [prev.present, ...prev.future].slice(0, MAX_HISTORY_STATES)
      };
    });
  }, []);

  const redo = useCallback(() => {
    setHistory((prev) => {
      if (prev.future.length === 0 || !prev.present) {
        return prev;
      }
      const [next, ...rest] = prev.future;
      return {
        ...prev,
        past: [...prev.past, prev.present].slice(-MAX_HISTORY_STATES),
        present: next,
        future: rest
      };
    });
  }, []);

  const discard = useCallback(() => {
    setHistory((prev) => ({
      past: [],
      present: prev.baseline,
      future: [],
      baseline: prev.baseline
    }));
  }, []);

  useEffect(() => {
    if (!shortcutsEnabled) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (isEditableElement(event.target)) {
        return;
      }
      const mod = event.ctrlKey || event.metaKey;
      if (!mod) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        undo();
      } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
        event.preventDefault();
        redo();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [shortcutsEnabled, undo, redo]);

  const isDirty =
    history.present !== null &&
    history.baseline !== null &&
    history.present !== history.baseline;

  return {
    layout: history.present,
    baseline: history.baseline,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    changeCount: history.past.length,
    isDirty,
    resetFromServer,
    pushDraft,
    undo,
    redo,
    discard
  };
}
