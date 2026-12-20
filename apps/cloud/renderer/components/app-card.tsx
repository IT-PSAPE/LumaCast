import type { KeyboardEvent, MouseEvent } from "react";
import { DotsThree } from '@phosphor-icons/react';
import type { SelectionModifiers } from "@lumacast/selection";
import {
  Banner,
  Body,
  Button,
  Checkbox,
  Label,
  Panel,
  PointContextMenu,
  Progress,
  cn,
  usePointContextMenu,
  type MenuEntry,
} from "@lumacast/ui";
import type { AppState, HostPlatform, SuiteAppDescriptor } from "@lumacast/suite";
import type { OperationSnapshot, SelfUpdateState } from "../../shared/desktop-api";
import {
  failureAdvice,
  failureHeadline,
  isCancellable,
  operationStatusLabel,
  primaryAction,
  revealLabel,
  type PrimaryActionKind,
} from "../presentation";
import { AppIcon } from "./app-icon";

interface AppCardProps {
  descriptor: SuiteAppDescriptor;
  state: AppState;
  isSelf: boolean;
  /** The version shown beside the name: the installed one, or LumaCloud's own. */
  version: string | null;
  selfUpdate?: SelfUpdateState;
  activeOperation?: OperationSnapshot;
  platform: HostPlatform;
  /** No connection: Install and Update are disabled (the window's offline banner says why). */
  offline?: boolean;
  /** This card's Check for Updates is running. */
  checking?: boolean;
  /** Select mode is on: the card shows a checkbox instead of More actions, and a click ticks it. */
  selectMode: boolean;
  /** Whether this app can be ticked at all (released or installed, and not LumaCloud). */
  selectable: boolean;
  selected: boolean;
  selectionDisabled?: boolean;
  actionPending?: boolean;
  /** Collection shortcuts (select all, clear, delete) for keys pressed anywhere inside the card. */
  onCollectionKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  onToggleSelect: (modifiers: SelectionModifiers) => void;
  onPrimaryAction: (action: PrimaryActionKind) => void;
  onOpen: () => void;
  onReveal: () => void;
  onVersions: () => void;
  onUninstall: () => void;
  onCancel: () => void;
  cancelPending?: boolean;
  /** The newest finished operation worth surfacing: a failure, or an install with an unverified publisher. */
  outcome?: OperationSnapshot;
  retryDisabled?: boolean;
  onRetryOutcome?: () => void;
  onOpenLogs?: () => void;
  onDismissOutcome?: () => void;
}

/** A plain click in select mode toggles; Shift extends a range; Cmd/Ctrl toggles as usual. */
function toggleModifiers(event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }): SelectionModifiers {
  if (event.shiftKey || event.metaKey || event.ctrlKey) {
    return { shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey };
  }
  return { shiftKey: false, metaKey: false, ctrlKey: true };
}

const INTERACTIVE = "button, a, input, select, textarea, label, [role='checkbox'], [role='menu']";

export function AppCard({
  descriptor,
  state,
  isSelf,
  version,
  selfUpdate,
  activeOperation,
  platform,
  offline = false,
  checking = false,
  selectMode,
  selectable,
  selected,
  selectionDisabled = false,
  actionPending = false,
  onCollectionKeyDown,
  onToggleSelect,
  onPrimaryAction,
  onOpen,
  onReveal,
  onVersions,
  onUninstall,
  onCancel,
  cancelPending = false,
  outcome,
  retryDisabled = false,
  onRetryOutcome,
  onOpenLogs,
  onDismissOutcome,
}: AppCardProps) {
  const primary = primaryAction(state, activeOperation ? [activeOperation] : [], selfUpdate, checking);
  const menu = usePointContextMenu();
  const blockedByOffline = offline && (primary.action === "install" || primary.action === "update");
  const canToggle = selectMode && selectable && !selectionDisabled;
  const isTicked = selectMode && selected;
  const selfDownloading = isSelf && selfUpdate?.status === "downloading";

  const menuEntries: MenuEntry[] = [
    ...(state.installed && !isSelf
      ? [
          { id: "open", label: "Open", onSelect: onOpen },
          { id: "reveal", label: revealLabel(platform), onSelect: onReveal },
        ]
      : []),
    ...(state.releases.length > 0 || state.latest
      ? [{ id: "versions", label: "Versions and Release Notes…", onSelect: onVersions }]
      : []),
    ...(state.installed && !isSelf
      ? [
          { separator: true as const },
          { id: "uninstall", label: "Uninstall…", danger: true, onSelect: onUninstall },
        ]
      : []),
  ];

  function stopModified(event: MouseEvent<HTMLElement>): boolean {
    event.stopPropagation();
    return event.metaKey || event.ctrlKey || event.shiftKey;
  }

  return (
    <Panel
      variant="raised"
      fill={false}
      role="group"
      aria-label={`${descriptor.productName}${isTicked ? ", selected" : ""}`}
      tabIndex={0}
      data-app={descriptor.id}
      data-selected={isTicked ? "true" : undefined}
      className={cn(
        "h-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
        canToggle && "cursor-pointer",
        isTicked && "ring-2 ring-brand ring-inset",
      )}
      onClick={(event) => {
        if (!canToggle) return;
        if (event.target instanceof Element && event.target.closest(INTERACTIVE)) return;
        onToggleSelect(toggleModifiers(event));
      }}
      onKeyDown={(event) => {
        if (selectMode) onCollectionKeyDown?.(event);
        if (event.defaultPrevented || !canToggle) return;
        if (event.target !== event.currentTarget) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        onToggleSelect(toggleModifiers(event));
      }}
    >
      <Panel.Header divided={false}>
        <Panel.HeaderContent>
          <AppIcon app={descriptor.id} />
          <span className="flex min-w-0 flex-1 items-baseline gap-2">
            <Label.md tone="primary">{descriptor.productName}</Label.md>
            {version ? <>{" "}<Label.sm tone="muted">{version}</Label.sm></> : null}
          </span>
        </Panel.HeaderContent>
        <Panel.HeaderActions>
          {selectMode ? (
            <Checkbox
              hideLabel
              aria-label={`Select ${descriptor.productName}`}
              checked={isTicked}
              disabled={!selectable || selectionDisabled}
              onCheckedChange={() => onToggleSelect({ shiftKey: false, metaKey: false, ctrlKey: true })}
            />
          ) : (
            <>
              <Button.Icon
                label={`More actions for ${descriptor.productName}`}
                variant="ghost"
                aria-haspopup="menu"
                disabled={actionPending || menuEntries.length === 0}
                onClick={(event) => {
                  if (stopModified(event)) return;
                  const rect = event.currentTarget.getBoundingClientRect();
                  menu.show({
                    clientX: rect.left,
                    clientY: rect.bottom + 4,
                    preventDefault: () => event.preventDefault(),
                  });
                }}
              >
                <DotsThree />
              </Button.Icon>
              <PointContextMenu
                open={menu.open}
                position={menu.position}
                entries={menuEntries}
                label={`More actions for ${descriptor.productName}`}
                onClose={menu.close}
              />
            </>
          )}
        </Panel.HeaderActions>
      </Panel.Header>
      <Panel.Body padded className="flex flex-1 flex-col gap-3 pt-0">
        <Body.sm tone="muted">{descriptor.summary}</Body.sm>

        <div className="mt-auto flex flex-col gap-3">
          {activeOperation ? (
            <div className="flex items-center gap-3">
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Label.sm tone="secondary">{operationStatusLabel(activeOperation)}</Label.sm>
                <Progress size="sm" value={activeOperation.progress.percent} label={operationStatusLabel(activeOperation)} />
              </div>
              {isCancellable(activeOperation) ? (
                <Button
                  size="sm"
                  disabled={cancelPending}
                  onClick={(event) => {
                    if (stopModified(event)) return;
                    onCancel();
                  }}
                >
                  {cancelPending ? "Cancelling…" : "Cancel"}
                </Button>
              ) : null}
            </div>
          ) : selfDownloading ? (
            <div className="flex flex-col gap-1.5">
              <Label.sm tone="secondary">
                {selfUpdate?.percent != null ? `Downloading update ${Math.round(selfUpdate.percent)}%` : "Downloading update"}
              </Label.sm>
              <Progress size="sm" value={selfUpdate?.percent ?? null} label="Downloading LumaCloud update" />
            </div>
          ) : (
            <Button
              variant={primary.action === "install" || primary.action === "update" || primary.action === "self-install" || primary.action === "self-restart" ? "primary" : "default"}
              fullWidth
              disabled={actionPending || primary.action === "none" || blockedByOffline}
              onClick={(event) => {
                if (stopModified(event)) return;
                onPrimaryAction(primary.action);
              }}
            >
              {primary.label}
            </Button>
          )}

          {!activeOperation && outcome?.status === "failed" ? (
            <Banner tone="error" size="sm">
              <Banner.Icon />
              <Banner.Content>
                <Banner.Title>{failureHeadline(outcome, descriptor.productName)}</Banner.Title>
                <Banner.Description>{[outcome.error ?? "The operation failed.", failureAdvice(outcome)].filter(Boolean).join(" ")}</Banner.Description>
              </Banner.Content>
              <Banner.Dismiss onClick={(event) => { event.stopPropagation(); onDismissOutcome?.(); }} />
              <Banner.Actions>
                <Button size="sm" disabled={retryDisabled} onClick={(event) => { event.stopPropagation(); onRetryOutcome?.(); }}>
                  Retry
                </Button>
                <Button variant="ghost" size="sm" onClick={(event) => { event.stopPropagation(); onOpenLogs?.(); }}>
                  Open Logs
                </Button>
              </Banner.Actions>
            </Banner>
          ) : null}
          {!activeOperation && outcome?.status === "done" ? (
            <Body.sm className="text-warning">{outcome.verification?.message ?? "Unverified publisher."}</Body.sm>
          ) : null}
        </div>
      </Panel.Body>
    </Panel>
  );
}
