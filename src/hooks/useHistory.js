import { useState, useCallback } from 'react';

const MAX_HISTORY = 50;

export function useHistory(initialState = []) {
  const [past, setPast] = useState([]);
  const [present, setPresent] = useState(initialState);
  const [future, setFuture] = useState([]);

  const set = useCallback((newPresent) => {
    if (newPresent === present) return;
    setPast((p) => [...p.slice(-(MAX_HISTORY - 1)), present]);
    setPresent(newPresent);
    setFuture([]);
  }, [present]);

  const undo = useCallback(() => {
    if (past.length === 0) return;
    const previous = past[past.length - 1];
    setPast((p) => p.slice(0, p.length - 1));
    setFuture((f) => [present, ...f]);
    setPresent(previous);
  }, [past, present]);

  const redo = useCallback(() => {
    if (future.length === 0) return;
    const next = future[0];
    setPast((p) => [...p.slice(-(MAX_HISTORY - 1)), present]);
    setFuture((f) => f.slice(1));
    setPresent(next);
  }, [future, present]);

  const clear = useCallback((newPresent) => {
    setPast([]);
    setPresent(newPresent);
    setFuture([]);
  }, []);

  return { state: present, set, undo, redo, clear };
}
