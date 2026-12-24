import { Button, StatusDot, cv } from '@lumacast/ui';
import { useOutputChannelActions, useOutputChannels, type OutputChannelEntry } from '../../contexts/output-channels';
import { ndiOutputStatusLabel, ndiOutputTone } from '../../utils/ndi-output-status';
import { keepActivationKeys } from '../../utils/keep-activation-keys';
import { OutputsPopover } from './outputs-popover';

// A plain button when off, green edge when on (live or ready), amber when on but failing.
// Never red: the dot (`ndiOutputTone`) and the border follow the same rule.
const outputBorderStyles = cv({
  base: 'max-w-40 border px-2 @max-[760px]/toolbar:max-w-22',
  variants: {
    status: {
      live: 'border-success-border',
      ready: 'border-success-border',
      unavailable: 'border-warning-border',
      off: 'border-transparent',
    },
  },
});

/** On and off for the first output in the application toolbar, and a panel with all of them. */
export function OutputToggles() {
  const [first, ...others] = useOutputChannels();
  const { toggle } = useOutputChannelActions();
  return (
    <>
      {first ? <OutputToggle {...first} onToggle={() => toggle(first.channel.id)} /> : null}
      <OutputsPopover untoggled={others} onTriggerKeyDown={keepActivationKeys} />
    </>
  );
}

function OutputToggle({ channel, status, onToggle }: OutputChannelEntry & { onToggle: () => void }) {
  const text = ndiOutputStatusLabel(channel.name, status);
  return (
    <Button
      size="md"
      onClick={onToggle}
      onKeyDown={keepActivationKeys}
      className={outputBorderStyles({ status: status.kind })}
      pressed={status.kind !== 'off'}
      title={status.kind === 'unavailable' && status.message ? `${text}: ${status.message}` : text}
      data-output={channel.id}
      data-output-status={status.kind}
    >
      <StatusDot tone={ndiOutputTone[status.kind]} size="md" />
      <span className="min-w-0 truncate">{channel.name}</span>
    </Button>
  );
}
