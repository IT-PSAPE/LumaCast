import { ArrowUUpLeft, ArrowUUpRight, Button } from '@lumacast/ui';
import { keys } from '../shortcuts';
import { useSession } from '../state/context';
import { useFlux } from '../state/store';

/** Takes back the last change in the library: an edit, a flag, stars, a removal or a run of Auto. */
export function UndoButtons() {
  const session = useSession();
  const { undo, redo } = useFlux((state) => state.history);
  return (
    <>
      <Button.Icon
        label="Undo"
        title={undo ? `Undo ${undo} (${keys('mod+Z')})` : 'Undo'}
        disabled={!undo}
        onClick={() => void session.travel('undo')}
      >
        <ArrowUUpLeft />
      </Button.Icon>
      <Button.Icon
        label="Redo"
        title={redo ? `Redo ${redo} (${keys('mod+shift+Z')})` : 'Redo'}
        disabled={!redo}
        onClick={() => void session.travel('redo')}
      >
        <ArrowUUpRight />
      </Button.Icon>
    </>
  );
}
