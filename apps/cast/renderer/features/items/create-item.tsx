import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { ItemType } from '@lumacast/composition';
import { CreateItemDialog } from './create-item-dialog';
import { useOpenProject } from '../../contexts/use-project-switch';
import { useLyricEditor } from './lyric-editor';

interface CreateItemContextValue {
  open: (type: ItemType) => void;
  close: () => void;
}
const CreateItemContext = createContext<CreateItemContextValue | null>(null);

export function useCreateItem(): CreateItemContextValue {
  const ctx = useContext(CreateItemContext);
  if (!ctx) throw new Error('useCreateItem must be used within CreateItemProvider');
  return ctx;
}

// Presentations are made in the small dialog; lyrics open the lyric editor,
// which creates nothing until it is saved.
export function CreateItemProvider({ children }: { children: ReactNode }) {
  const { openNew: openNewLyric } = useLyricEditor();
  const [isOpen, setIsOpen] = useState(false);
  const project = useOpenProject();

  const open = useCallback((type: ItemType) => {
    if (type === 'lyric') openNewLyric();
    else setIsOpen(true);
  }, [openNewLyric]);
  const close = useCallback(() => setIsOpen(false), []);

  const value = useMemo<CreateItemContextValue>(() => ({ open, close }), [open, close]);

  return (
    <CreateItemContext.Provider value={value}>
      {children}
      <CreateItemDialog key={project} isOpen={isOpen} onClose={close} />
    </CreateItemContext.Provider>
  );
}
