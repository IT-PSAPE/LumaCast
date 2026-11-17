import { useEffect, useRef, useState } from "react";
import { FolderOpen, Plus, Trash2, Copy, Check } from "lucide-react";
import type { AgentSettings, ExportOptions } from "@lumacast/photo-model";
import type { DesktopAPI } from "../shared/desktop-api";
import {
  Checkbox,
  Field,
  Modal,
  NumberField,
  Button,
  Select,
  Switch,
  TextField,
} from "@lumacast/ui";

function useDialogTask() {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(task: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return {
    busy,
    error,
    setError,
    run,
    close: (onClose: () => void) => {
      if (!pending.current) onClose();
    },
  };
}

export function ExportDialog({
  open,
  onClose,
  count,
  onExport,
  api,
}: {
  open: boolean;
  onClose: () => void;
  count: number;
  onExport: (options: Omit<ExportOptions, "ids">) => Promise<void>;
  api: DesktopAPI;
}) {
  const [directory, setDirectory] = useState("");
  const [format, setFormat] = useState<"jpeg" | "png" | "webp">("jpeg");
  const [quality, setQuality] = useState(90);
  const [resize, setResize] = useState(false);
  const [size, setSize] = useState(2400);
  const [suffix, setSuffix] = useState("-edited");
  const { busy, error, setError, run, close } = useDialogTask();
  useEffect(() => {
    if (open) setError("");
  }, [open, setError]);
  return (
    <Modal
      open={open}
      onClose={() => close(onClose)}
      closeDisabled={busy}

      className="w-[min(520px,95vw)]"

    ><Modal.Header><Modal.Title>{`Export ${count} photo${count === 1 ? "" : "s"}`}</Modal.Title></Modal.Header>
      <div className="flex min-h-0 flex-col gap-4 overflow-auto p-4">
        <p className="text-tertiary">
          Create edited copies. Your originals stay untouched.
        </p>
        <div className="flex items-end gap-2">
          <Field className="flex-1" disabled={busy}>
            <Field.Label>Export destination</Field.Label>
            <TextField
              placeholder="Choose a folder"
              value={directory}
              disabled={busy}
              onValueChange={setDirectory}
            />
          </Field>
          <Button.Icon
            aria-label="Choose export folder"
            disabled={busy}
            onClick={() => void run(async () => {
              const p = await api.chooseDirectory();
              if (p) setDirectory(p);
            })}
          >
            <FolderOpen size={16} />
          </Button.Icon>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Field disabled={busy}>
            <Field.Label>Format</Field.Label>
            <Select
              disabled={busy}
              value={format}
              onValueChange={setFormat}
              options={[
                { value: "jpeg", label: "JPEG" },
                { value: "png", label: "PNG" },
                { value: "webp", label: "WebP" },
              ]}
            />
          </Field>
          <Field disabled={busy || format === "png"}>
            <Field.Label>Quality</Field.Label>
            <NumberField
              min={1}
              max={100}
              disabled={busy || format === "png"}
              value={quality}
              onValueChange={setQuality}
            />
          </Field>
        </div>
        <Field disabled={busy}>
          <Field.Label>Filename suffix</Field.Label>
          <TextField
            disabled={busy}
            value={suffix}
            onValueChange={setSuffix}
          />
        </Field>
        <Checkbox
          label="Resize to maximum dimension"
          disabled={busy}
          checked={resize}
          onCheckedChange={setResize}
        />
        {resize && (
          <Field disabled={busy}>
            <Field.Label>Longest edge (pixels)</Field.Label>
            <NumberField
              disabled={busy}
              min={16}
              max={20000}
              value={size}
              onValueChange={setSize}
            />
          </Field>
        )}
        <p className="text-tertiary label-xs">
          sRGB output · Location metadata removed · Existing filenames get a
          unique suffix
        </p>
        {error && (
          <p role="alert" className="mt-2 text-error [overflow-wrap:anywhere]">
            {error}
          </p>
        )}
      </div>
          <Modal.Footer>{<>
          <Button size="sm" disabled={busy} onClick={() => close(onClose)}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!directory || !count || busy}
            onClick={() => void run(async () => {
              await onExport({
                directory,
                format,
                quality,
                maxDimension: resize ? size : undefined,
                suffix,
              });
              onClose();
            })}
          >
            {busy ? "Starting…" : "Export photos"}
          </Button>
        </>}</Modal.Footer>
    </Modal>
  );
}
export function AgentDialog({
  open,
  onClose,
  api,
}: {
  open: boolean;
  onClose: () => void;
  api: DesktopAPI;
}) {
  const [settings, setSettings] = useState<AgentSettings>();
  const { busy, error, setError, run, close } = useDialogTask();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let cancelled = false;
    if (open) {
      setSettings(undefined);
      setError("");
      setCopied(false);
      api
        .settings()
        .then((next) => { if (!cancelled) setSettings(next); })
        .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); });
    }
    return () => { cancelled = true; };
  }, [open, api, setError]);
  const save = async (roots: string[], enabled = settings?.enabled ?? false) => {
    try {
      setSettings(await api.updateSettings(enabled, roots));
    } catch (e) {
      // Recover the actual grants if an update partially succeeded, preserving
      // the primary error even when refreshing settings also fails.
      try { setSettings(await api.settings()); } catch { /* Keep the previous grants. */ }
      throw e;
    }
  };
  return (
    <Modal
      open={open}
      onClose={() => close(onClose)}
      closeDisabled={busy}

      className="w-[min(520px,95vw)]"
    ><Modal.Header><Modal.Title>Local agent access</Modal.Title></Modal.Header>
      <div className="min-h-0 overflow-auto p-4">
      <p className="text-tertiary">
        Connect MCP-compatible agents to your library. Edits appear here, with
        the same undo history as manual changes.
      </p>
      {settings && (
        <>
          <div className="mt-5 flex items-center justify-between gap-4 border-y border-primary py-4">
            <div>
              <strong>Allow agent access</strong>
              <p className="text-tertiary label-xs">
                Off by default. When on, authenticated clients on this computer
                can read and edit your library while Lumaflux is open.
              </p>
            </div>
            <Field labelPlacement="hidden" disabled={busy}>
              <Field.Label>Allow agent access</Field.Label>
              <Switch
                checked={settings.enabled}
                disabled={busy}
                onCheckedChange={(checked) => void run(() => save(settings.roots, checked))}
              />
            </Field>
          </div>
          {settings.enabled && (
            <>
          <h3 className="mb-2 mt-6 text-sm font-medium">Allowed folders</h3>
          <p className="text-tertiary label-xs">
            Agents can import from and export to these folders. With no allowed
            folders, agents can still work with the imported library.
          </p>
          <div className="my-3 [&>div]:flex [&>div]:items-center [&>div]:gap-2 [&>div]:py-2 [&_span]:flex-1 [&_span]:text-secondary [&_span]:[overflow-wrap:anywhere]">
            {settings.roots.map((root) => (
              <div key={root}>
                <span>{root}</span>
                <Button.Icon
                  size="sm"
                  aria-label={`Remove ${root}`}
                  disabled={busy}
                  onClick={() => void run(() => save(settings.roots.filter((r) => r !== root)))}
                >
                  <Trash2 size={14} />
                </Button.Icon>
              </div>
            ))}
          </div>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void run(async () => {
              const p = await api.chooseDirectory();
              if (p && !settings.roots.includes(p))
                await save([...settings.roots, p]);
            })}
          >
            <Plus size={13} />
            Add folder
          </Button>
          <h3 className="mb-2 mt-6 text-sm font-medium">Client configuration</h3>
          <p className="text-tertiary label-xs">
            Requires Node.js. Keep Lumaflux running. Add this to your agent’s
            MCP configuration.
          </p>
          <pre className="my-3 max-h-60 select-text overflow-auto rounded-container border border-primary bg-primary p-3 text-annotation">{settings.clientConfig}</pre>
          <Button
            size="sm"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(settings.clientConfig);
                setCopied(true);
              } catch {
                setError(
                  "Could not copy. Select the configuration text and copy it.",
                );
              }
            }}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}Copy
            configuration
          </Button>
          {settings.endpoint && (
            <p className="text-tertiary label-xs">
              Connected endpoint: {settings.endpoint}
            </p>
          )}
            </>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="mt-2 text-error [overflow-wrap:anywhere]">
          {error}
        </p>
      )}
      </div>
    </Modal>
  );
}
