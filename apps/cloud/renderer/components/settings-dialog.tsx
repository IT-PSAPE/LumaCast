import { Body, Button, Field, Label, Modal, SegmentedControl, Switch } from "@lumacast/ui";
import { suiteApp } from "@lumacast/suite";
import type { CloudDesktopAPI, CloudSettingsPatch, SuiteOverview } from "../../shared/desktop-api";
import { useActionFeedback } from "../hooks/use-cloud-actions";
import { ActionErrors } from "./action-errors";
import { AppIcon } from "./app-icon";

type SettingsAction = { kind: "settings"; patch: CloudSettingsPatch } | { kind: "revoke"; app: Parameters<CloudDesktopAPI["revoke"]>[0] };

interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
  overview: SuiteOverview;
  api: CloudDesktopAPI;
}

/** Settings apply as they change, so there is no Save. */
export function SettingsDialog({ open, onClose, overview, api }: SettingsDialogProps) {
  const { settings, host } = overview;
  const feedback = useActionFeedback<SettingsAction>(api);
  const busy = !feedback.ready || feedback.isBusy("settings");
  const run = (action: SettingsAction) => {
    void feedback.run("settings", action,
      action.kind === "revoke" ? `Couldn't revoke access for ${suiteApp(action.app).productName}.` : "Couldn't save settings.",
      (current) => action.kind === "revoke" ? current.revoke(action.app) : current.updateSettings(action.patch));
  };
  const systemScopeDisabled = host.platform === "win32" && !host.systemScopeWritable;

  return (
    <Modal open={open} onClose={onClose}>
      <Modal.Header><Modal.Title>Settings</Modal.Title></Modal.Header>
      <Modal.Body className="flex flex-col gap-6 overflow-y-auto px-4 py-4">
        <ActionErrors failures={feedback.failures} onRetry={(failure) => run(failure.action)} onDismiss={feedback.dismiss} isBusy={() => busy} />

        <section aria-labelledby="settings-install-location" className="flex flex-col gap-3">
          <h3 id="settings-install-location" className="m-0"><Label.md tone="primary" weight="strong">Install location</Label.md></h3>
          <div className="flex items-center justify-between gap-4">
            <div className="flex min-w-0 flex-col">
              <Label.md tone="primary" id="settings-install-scope">Install apps for</Label.md>
              <Label.sm tone="muted" title={host.installLocations[settings.installScope]}>
                {host.installLocations[settings.installScope]}
              </Label.sm>
            </div>
            <SegmentedControl
              aria-labelledby="settings-install-scope"
              value={settings.installScope}
              onValueChange={(value) => {
                if (value === "user" || value === "system") run({ kind: "settings", patch: { installScope: value } });
              }}
            >
              <SegmentedControl.Label value="user" disabled={busy}>For me</SegmentedControl.Label>
              <SegmentedControl.Label value="system" disabled={busy || systemScopeDisabled}>All users</SegmentedControl.Label>
            </SegmentedControl>
          </div>
          {systemScopeDisabled ? <Body.sm tone="muted">All users needs administrator rights on this PC.</Body.sm> : null}
        </section>

        <section aria-labelledby="settings-updates" className="flex flex-col gap-3">
          <h3 id="settings-updates" className="m-0"><Label.md tone="primary" weight="strong">Updates</Label.md></h3>
          <Field labelPlacement="inline" className="justify-between">
            <Field.Label>Check for updates when LumaCloud opens</Field.Label>
            <Switch
              checked={settings.checkOnLaunch}
              disabled={busy}
              onCheckedChange={(checked) => run({ kind: "settings", patch: { checkOnLaunch: checked } })}
            />
          </Field>
          <Field labelPlacement="inline" className="justify-between">
            <Field.Label>Check for updates in the background</Field.Label>
            <Switch
              checked={settings.checkInBackground}
              disabled={busy}
              onCheckedChange={(checked) => run({ kind: "settings", patch: { checkInBackground: checked } })}
            />
          </Field>
        </section>

        <section aria-labelledby="settings-grants" className="flex flex-col gap-3">
          <h3 id="settings-grants" className="m-0"><Label.md tone="primary" weight="strong">Apps LumaCloud can manage</Label.md></h3>
          {settings.grants.length === 0 ? (
            <Body.sm tone="muted">None yet. LumaCloud asks the first time it acts on an app.</Body.sm>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-3 p-0">
              {settings.grants.map((grant) => (
                <li key={grant.app} className="flex items-center gap-3">
                  <AppIcon app={grant.app} />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <Label.md tone="primary">{suiteApp(grant.app).productName}</Label.md>
                    <Label.sm tone="muted">{grant.bundleId}</Label.sm>
                  </div>
                  <Button
                    size="sm"
                    disabled={busy}
                    aria-label={`Revoke ${suiteApp(grant.app).productName}`}
                    onClick={() => run({ kind: "revoke", app: grant.app })}
                  >
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </Modal.Body>
    </Modal>
  );
}
