import { useEffect } from 'react';
import { useToast, type ToastTone } from '@lumacast/ui';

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
    toast({ description: message, tone: actionNotificationTone(message), duration: 6000 });
  }, [message, sequence, toast]);
  return null;
}
