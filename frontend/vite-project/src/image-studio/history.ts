import { useCallback, useRef, useState } from "react";
import { initialRecipe, type Recipe } from "./recipe";
type Entry = { recipe: Recipe; label: string };
const initial: Entry = { recipe: initialRecipe, label: "Original opened" };

export function useRecipeHistory() {
  const [entries, setEntries] = useState<Entry[]>([initial]);
  const [index, setIndex] = useState(0);
  const [value, setValue] = useState(initialRecipe);
  const current = useRef(initialRecipe),
    interaction = useRef<{ recipe: Recipe; label: string } | null>(null);
  const list = useRef<Entry[]>([initial]),
    cursor = useRef(0);
  const record = useCallback((recipe: Recipe, label: string) => {
    const updated = [
      ...list.current.slice(0, cursor.current + 1),
      { recipe, label },
    ].slice(-80);
    list.current = updated;
    cursor.current = updated.length - 1;
    setEntries(updated);
    setIndex(cursor.current);
  }, []);
  const set = useCallback(
    (change: (previous: Recipe) => Recipe, label: string) => {
      const recipe = change(current.current);
      if (recipe === current.current) return;
      current.current = recipe;
      setValue(recipe);
      if (interaction.current) interaction.current.label = label;
      else record(recipe, label);
    },
    [record],
  );
  const begin = useCallback(() => {
    interaction.current ??= { recipe: current.current, label: "Adjust" };
  }, []);
  const end = useCallback(() => {
    const pending = interaction.current;
    interaction.current = null;
    if (pending && pending.recipe !== current.current)
      record(current.current, pending.label);
  }, [record]);
  const go = useCallback(
    (i: number) => {
      end();
      if (i < 0 || i >= list.current.length || i === cursor.current) return;
      cursor.current = i;
      current.current = list.current[i].recipe;
      setIndex(i);
      setValue(current.current);
    },
    [end],
  );
  const reset = useCallback(() => {
    interaction.current = null;
    list.current = [initial];
    cursor.current = 0;
    current.current = initialRecipe;
    setEntries(list.current);
    setIndex(0);
    setValue(initialRecipe);
  }, []);
  const undo = useCallback(() => {
    end();
    go(cursor.current - 1);
  }, [end, go]);
  const redo = useCallback(() => {
    end();
    go(cursor.current + 1);
  }, [end, go]);
  return { entries, index, value, set, begin, end, go, reset, undo, redo };
}
