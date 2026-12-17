import {
  ListRow,
  Label,
  Button,
  SegmentedControl,
  Switch,
  Heading,
  Field,
} from "@lumacast/ui";
import { suiteApp } from "@lumacast/suite";
import type {
  CloudDesktopAPI,
  CloudSettingsPatch,
  SuiteOverview,
} from "../../shared/desktop-api";
import { ActionErrors } from "../components/action-errors";
import { useActionFeedback } from "../hooks/use-cloud-actions";

type SettingsAction = { kind: "settings"; patch: CloudSettingsPatch } | { kind: "revoke"; app: Parameters<CloudDesktopAPI["revoke"]>[0] };

interface SettingsScreenProps {
  overview: SuiteOverview;
  api: CloudDesktopAPI;
}

export function SettingsScreen({ overview, api }: SettingsScreenProps) {
  const { settings, host } = overview;
  const feedback = useActionFeedback<SettingsAction>(api);
  const busy = !feedback.ready || feedback.isBusy("settings");
  const run = (action: SettingsAction) => {
    void feedback.run("settings", action,
      action.kind === "revoke" ? `Could not revoke access for ${suiteApp(action.app).productName}.` : "Could not save settings.",
      (current) => action.kind === "revoke" ? current.revoke(action.app) : current.updateSettings(action.patch));
  };
  const systemScopeDisabled =
    host.platform === "win32" && !host.systemScopeWritable;

  return (
    <div className="flex flex-col gap-8">
      <Heading.lg>Settings</Heading.lg>
      <ActionErrors failures={feedback.failures} onRetry={(failure) => run(failure.action)} onDismiss={feedback.dismiss} isBusy={() => busy} />

      <section className="flex flex-col gap-3">
        <Heading.sm>Install location</Heading.sm>
        <SegmentedControl
          value={settings.installScope}
          onValueChange={(value) => {
            if (value === "user" || value === "system") run({ kind: "settings", patch: { installScope: value } });
          }}
        >
          <SegmentedControl.Label value="user" disabled={busy}>For me</SegmentedControl.Label>
          <SegmentedControl.Label value="system" disabled={busy || systemScopeDisabled}>
            All users
          </SegmentedControl.Label>
        </SegmentedControl>
        <p className="text-body-sm text-tertiary">
          {host.installLocations[settings.installScope]}
        </p>
      </section>

      <section className="flex flex-col gap-3">
        <Heading.sm>Updates</Heading.sm>
        <Field labelPlacement="inline"><Field.Label>Check for updates on launch</Field.Label>
          <Switch
            checked={settings.checkOnLaunch}
            disabled={busy}
            onCheckedChange={(checked) => {
              run({ kind: "settings", patch: { checkOnLaunch: checked } });
            }}
          />
        </Field>
        <Field labelPlacement="inline"><Field.Label>Check for updates in background</Field.Label>
          <Switch
            checked={settings.checkInBackground}
            disabled={busy}
            onCheckedChange={(checked) => {
              run({ kind: "settings", patch: { checkInBackground: checked } });
            }}
          />
        </Field>
      </section>

      <section className="flex flex-col gap-3">
        <Heading.sm>Permissions</Heading.sm>
        {settings.grants.length === 0 ? (
          <p className="text-body-sm text-tertiary">No apps granted yet.</p>
        ) : (
          <div className="flex flex-col gap-2">
            {settings.grants.map((grant) => (
              <ListRow key={grant.app} actions="always">
                <ListRow.Content>
                  <Label.md tone="primary">{suiteApp(grant.app).productName}</Label.md>
                  <Label.sm tone="muted" className="w-full">{grant.bundleId}</Label.sm>
                </ListRow.Content>
                <ListRow.Actions>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      run({ kind: "revoke", app: grant.app });
                    }}
                  >
                    Revoke
                  </Button>
                </ListRow.Actions>
              </ListRow>
            ))}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <Heading.sm>About</Heading.sm>
        <div className="flex items-center justify-between gap-4">
          <span className="text-body-md text-secondary">
            LumaCloud {host.cloudVersion}
          </span>
          <Button
            variant="ghost"
            onClick={() => {
              void api.checkForSelfUpdate();
            }}
          >
            Check for Updates
          </Button>
        </div>
      </section>
    </div>
  );
}
