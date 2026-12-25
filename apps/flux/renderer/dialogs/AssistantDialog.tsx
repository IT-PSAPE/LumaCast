import type { AgentSettings, Shoot } from '@lumacast/photo-model';
import { Body, Button, Check, Field, Label, Modal, Plus, Spinner, Switch, Textarea } from '@lumacast/ui';
import { Copy, Folder, Trash } from '@phosphor-icons/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSession } from '../state/context';
import { useFlux } from '../state/store';
import { openShoot } from '../state/view';

const MOST_FOLDERS = 50;

/** What no switch can say about these photos. The assistant reads it with the shoot. */
function Notes({ shoot }: { shoot: Shoot }) {
  const session = useSession(), [notes, setNotes] = useState(shoot.auto.notes);
  const unsaved = useRef<string | null>(null);
  const save = useCallback(() => { if (unsaved.current !== null) session.saveNotes(shoot.id, unsaved.current); unsaved.current = null; }, [session, shoot.id]);
  // Escape closes the dialog without leaving the field first.
  useEffect(() => save, [save]);
  return <Field>
    <Field.Label>Notes for {shoot.name}</Field.Label>
    <Textarea placeholder="Such as “skip photos of the car park”" rows={3} maxLength={4000} value={notes} onValueChange={(next) => { unsaved.current = next; setNotes(next); }} onBlur={save} />
  </Field>;
}

/** Lets another app on this computer work on the photos. */
export function AssistantDialog({ onClose }: { onClose: () => void }) {
  const session = useSession(), api = window.lumaflux, shoot = useFlux(openShoot);
  const [settings, setSettings] = useState<AgentSettings | null>(null), [copied, setCopied] = useState(false), [saving, setSaving] = useState(false);
  useEffect(() => { void api.settings().then(setSettings).catch((error: unknown) => { session.fail('Could not read the settings')(error); onClose(); }); }, [api, session, onClose]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  async function save(enabled: boolean, roots: string[]) {
    setSaving(true);
    await api.updateSettings(enabled, roots).then(setSettings).catch(session.fail('Could not save'));
    setSaving(false);
  }
  async function addFolder() {
    const folder = await api.chooseDirectory().catch(() => null);
    if (folder && settings && !settings.roots.includes(folder)) await save(settings.enabled, [...settings.roots, folder]);
  }
  return <Modal open onClose={onClose} size="sm">
    <Modal.Header><Modal.Title>Assistant</Modal.Title></Modal.Header>
    {settings ? <Modal.Body className="flex flex-col gap-4 overflow-y-auto p-4">
      <div className="flex flex-col gap-1">
        <Field labelPlacement="inline" className="justify-between gap-3">
          <Field.Label>Let an AI app edit photos here</Field.Label>
          <Switch checked={settings.enabled} disabled={saving} onCheckedChange={(enabled) => void save(enabled, settings.roots)} />
        </Field>
        <Body.md tone="secondary">It can see, flag, edit and export the photos in LumaFlux. Edits can be undone.</Body.md>
      </div>
      <div className="flex flex-col gap-1">
        <div className="flex h-7 items-center justify-between"><Label.md>Folders it may import from and export to</Label.md>
          <Button.Icon label="Add a folder" title="Add a folder" disabled={saving || settings.roots.length >= MOST_FOLDERS} onClick={() => void addFolder()}><Plus /></Button.Icon></div>
        {settings.roots.length ? settings.roots.map((root) => <div key={root} className="flex h-7 items-center gap-2">
          <Folder className="size-icon-md shrink-0 text-tertiary" /><Body.md className="min-w-0 flex-1 truncate" title={root}>{root}</Body.md>
          <Button.Icon size="sm" variant="ghost" label={`Remove ${root}`} title="Remove" disabled={saving} onClick={() => void save(settings.enabled, settings.roots.filter((one) => one !== root))}><Trash /></Button.Icon>
        </div>) : <Body.md tone="muted">None</Body.md>}
      </div>
      {shoot ? <Notes shoot={shoot} /> : null}
    </Modal.Body> : <Modal.Body className="flex h-40 items-center justify-center"><Spinner size="md" /></Modal.Body>}
    <Modal.Footer>
      <Button className="mr-auto" disabled={!settings?.enabled} title="Paste it into the AI app’s MCP settings" onClick={() => void navigator.clipboard.writeText(settings!.clientConfig).then(() => setCopied(true)).catch(session.fail('Could not copy'))}>
        {copied ? <Check className="size-button-glyph" /> : <Copy className="size-button-glyph" />}{copied ? 'Copied' : 'Copy setup'}</Button>
      <Button variant="primary" onClick={onClose}>Done</Button>
    </Modal.Footer>
  </Modal>;
}
