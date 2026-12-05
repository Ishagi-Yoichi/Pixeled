import { useCallback, useReducer } from 'react';
import { initialRecipe, type Recipe } from './recipe';

type History = { past: Recipe[]; present: Recipe; future: Recipe[]; group?: string };
type Action = { type: 'edit'; update: (current: Recipe) => Recipe; group?: string } | { type: 'undo' | 'redo' | 'end' | 'reset' };

const emptyHistory: History = { past: [], present: initialRecipe, future: [] };

function reduce(history: History, action: Action): History {
  const { past, present, future, group } = history;
  switch (action.type) {
    case 'edit': {
      const next = action.update(present);
      if (next === present) return history;
      return { past: action.group && action.group === group ? past : [...past.slice(-79), present], present: next, future: [], group: action.group };
    }
    case 'undo':
      return past.length ? { past: past.slice(0, -1), present: past[past.length - 1], future: [present, ...future] } : history;
    case 'redo':
      return future.length ? { past: [...past, present], present: future[0], future: future.slice(1) } : history;
    case 'end':
      return group ? { ...history, group: undefined } : history;
    case 'reset':
      return emptyHistory;
  }
}

export function useTimelineHistory() {
  const [state, dispatch] = useReducer(reduce, emptyHistory);
  return {
    recipe: state.present,
    canUndo: Boolean(state.past.length), canRedo: Boolean(state.future.length),
    edit: useCallback((update: (recipe: Recipe) => Recipe, group?: string) => dispatch({ type: 'edit', update, group }), []),
    end: useCallback(() => dispatch({ type: 'end' }), []),
    undo: useCallback(() => dispatch({ type: 'undo' }), []),
    redo: useCallback(() => dispatch({ type: 'redo' }), []),
  };
}
