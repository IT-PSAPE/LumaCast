import { useEffect, useRef, useState } from 'react';
import type { RecastApi } from '../shared/api';
import { choicesOf, usableItems, type State } from './store';

/** Column names of the open tables. JSON needs each name once, so they are only read when JSON is chosen. */
export function useColumnNames(state: State, api: RecastApi): ReadonlyMap<string, readonly string[]> {
  const [names, setNames] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
  const asked = useRef(new Set<string>());
  const choices = choicesOf(state);
  const wanted = choices?.kind === 'data' && choices.format === 'json' ? usableItems(state) : [];
  useEffect(() => {
    for (const { file, version } of wanted) {
      const key = `${file.id}:${version}`;
      if (file.extension === 'json' || asked.current.has(key)) continue;
      asked.current.add(key);
      void api.table(file.id).then((table) => {
        if (table) setNames((old) => new Map(old).set(file.id, table.columns.map((column) => column.name)));
      }, () => asked.current.delete(key));
    }
  });
  return names;
}
