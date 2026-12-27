import { useEffect } from 'react';
import { useToast, type ToastTone } from '@lumacast/ui';
import type { PresentationProgress } from '@lumacast/stream-model';
import { describeProblem } from './shared/problem';

const PRESENTATION_IMPORT_TOAST = 'presentation-import';

export function actionNotificationTone(message: string): ToastTone {
  if (message.startsWith('Saved ')) return 'success';
  if (/\b(disconnected|unavailable|not found|capture ended|could not restore)\b/i.test(message)) return 'warning';
  return 'error';
}

/** Publish into the host window's single notification stack, including when embedded in Cast. */
export function ActionNotifications({ message, sequence }: { message: string; sequence?: number }) {
  const { toast } = useToast();
  useEffect(() => {
    if (!message.trim()) return;
    const { title, description } = describeProblem(message);
    toast({ title, description, tone: actionNotificationTone(message), duration: 6000 });
  }, [message, sequence, toast]);
  return null;
}

export function presentationProgressLabel({ done, total }: PresentationProgress): string {
  return total > 0 ? `Converting slides: ${done} of ${total}` : 'Opening presentation…';
}

/** Follows a presentation import that no dialog shows: one dropped on the studio, or left running. */
export function PresentationImportNotification({ progress }: { progress: PresentationProgress | null }) {
  const { toast, dismiss } = useToast();
  const label = progress && presentationProgressLabel(progress);
  useEffect(() => {
    if (label) toast({ id: PRESENTATION_IMPORT_TOAST, title: 'Importing presentation', description: label, tone: 'info', duration: null });
    else dismiss(PRESENTATION_IMPORT_TOAST);
  }, [label, toast, dismiss]);
  return null;
}
