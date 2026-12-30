import { NDI_OUTPUT_NAMES } from '@lumacast/protocol';
import { Banner } from '@lumacast/ui';
import { useNdiDiagnostics, useNdiOutputStatus } from '../../contexts/app-context';
import { SectionShell } from './section-shell';
import { SenderCard } from './sender-card';

export function NdiOutputsSection() {
  const diagnostics = useNdiDiagnostics();
  const status = useNdiOutputStatus();
  // The two extra senders are of interest only while something uses them.
  const names = NDI_OUTPUT_NAMES.filter((name) => name === 'audience' || name === 'stage' || diagnostics?.senders[name]);
  return (
    <SectionShell title="NDI outputs">
      {!diagnostics ? <p className="text-body-sm text-tertiary">Waiting for NDI…</p> : (
        <>
          {diagnostics.lastError ? <Banner tone="error" size="sm">{diagnostics.lastError}</Banner> : null}
          {names.map((name) => (
            <SenderCard key={name} name={name} status={status[name]} sender={diagnostics.senders[name]} availabilityDrops={diagnostics.availabilityDrops[name]} />
          ))}
          {diagnostics.runtimePath ? <p className="select-text text-body-sm text-tertiary wrap-anywhere">NDI runtime: {diagnostics.runtimePath}</p> : null}
        </>
      )}
    </SectionShell>
  );
}
