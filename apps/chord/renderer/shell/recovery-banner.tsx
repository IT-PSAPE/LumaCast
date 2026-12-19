// Offers the unsaved documents a previous run left behind (a crash or power
// loss). Shown once at launch; each entry can be restored into the editor or
// discarded for good. Restoring goes through document navigation, so a
// document the user has already started editing is protected first.
import { useEffect, useState } from 'react';
import { Banner, Button, useToast } from '@lumacast/ui';
import type { RecoveryEntry } from '../../shared/desktop-api';
import { getApi } from '../api';
import { formatRecoveryTime } from '../utils/format-time';
import type { DocumentNavigationCommands } from './document-navigation';

// useToast exposes the shared imperative toast API without using React state.
// eslint-disable-next-line react-hooks/rules-of-hooks
const { toast } = useToast();

export function RecoveryBanner({ navigation }: { navigation: Pick<DocumentNavigationCommands, 'restoreRecovery'> }) {
  const [entries, setEntries] = useState<RecoveryEntry[]>([]);

  useEffect(() => {
    let cancelled = false;
    getApi().listRecovery().then((found) => {
      if (!cancelled) setEntries(found);
    }).catch(() => {
      if (!cancelled) toast({ description: "Couldn't check for unsaved changes from an earlier session.", tone: 'warning' });
    });
    return () => { cancelled = true; };
  }, []);

  const entry = entries[0];
  if (!entry) return null;
  const rest = entries.length - 1;
  const remove = () => setEntries((current) => current.filter((candidate) => candidate.id !== entry.id));

  return (
    <div className="px-2 pt-2" data-ui-region="recovery-banner">
      <Banner
        tone="warning"
        size="sm"
      >
        <Banner.Icon />
        <Banner.Content>
          <Banner.Title>Restore unsaved changes from {formatRecoveryTime(entry.savedAt)}?</Banner.Title>
          <Banner.Description>{entry.title || 'Untitled'}{rest > 0 ? ` (and ${rest} more)` : ''}. LumaChord closed before this was saved.</Banner.Description>
        </Banner.Content>
        <Banner.Actions>
            <Button variant="ghost" onClick={() => { void navigation.restoreRecovery(entry.id).then((restored) => { if (restored) remove(); }); }}>
              Restore
            </Button>
            <Button variant="ghost" onClick={() => { void getApi().clearRecovery(entry.id).catch(() => toast({ description: "Couldn't discard the saved copy. It may be offered again next launch.", tone: 'warning' })); remove(); }}>
              Discard
            </Button>
        </Banner.Actions>
      </Banner>
    </div>
  );
}
