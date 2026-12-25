import { Button, CaretLeft, CaretRight, Label, Rating } from '@lumacast/ui';
import { useSession } from '../state/context';
import { useFlux } from '../state/store';
import { activePhoto } from '../state/view';
import { FlagButtons } from './Flags';

/** Under one large photo in Library: its marks, with the photos before and after it on either side. */
export function LoupeBar() {
  const session = useSession();
  const photo = useFlux(activePhoto);
  return (
    <div className="grid h-toolbar-sm shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3 px-3">
      <Label.sm tone="secondary" className="min-w-0 truncate" title={photo?.name}>
        {photo?.name}
      </Label.sm>
      <div className="flex items-center gap-3">
        <Button.Icon variant="ghost" label="Previous photo" title="Previous (←)" disabled={!photo} onClick={() => session.go(-1)}>
          <CaretLeft />
        </Button.Icon>
        <FlagButtons
          flag={photo?.flag ?? null}
          disabled={!photo}
          onFlag={(flag) => void session.mark({ flag }, { advance: flag !== null })}
        />
        <Rating
          label="Stars"
          className="*:size-7"
          value={photo?.rating ?? 0}
          disabled={!photo}
          tabbable={false}
          onValueChange={(rating) => void session.mark({ rating })}
        />
        <Button.Icon variant="ghost" label="Next photo" title="Next (→)" disabled={!photo} onClick={() => session.go(1)}>
          <CaretRight />
        </Button.Icon>
      </div>
    </div>
  );
}
