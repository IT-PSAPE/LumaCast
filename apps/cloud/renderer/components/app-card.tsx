import { useState, type KeyboardEvent } from "react";
import { AppWindow, Check, Circle, DotsThree } from '@phosphor-icons/react';
import type { SelectionModifiers } from "@lumacast/selection";
import {
  Banner,
  Label,
  Panel,
  PointContextMenu,
  Paragraph,
  Progress,
  Button,
  usePointContextMenu,
  type MenuEntry,
} from "@lumacast/ui";
import type {
  AppState,
  HostPlatform,
  SuiteAppDescriptor,
  SuiteAppId,
} from "@lumacast/suite";
import type {
  OperationSnapshot,
  SelfUpdateState,
} from "../../shared/desktop-api";
import castIcon from "../assets/app-icons/cast.svg";
import cloudIcon from "../assets/app-icons/cloud.svg";
import fluxIcon from "../assets/app-icons/flux.svg";
import streamIcon from "../assets/app-icons/stream.svg";
import {
  failureAdvice,
  failureHeadline,
  isCancellable,
  operationStatusLabel,
  primaryAction,
  revealLabel,
  unavailableReason,
  type PrimaryActionKind,
} from "../presentation";

const APP_ICONS: Partial<Record<SuiteAppId, string>> = {
  cast: castIcon,
  cloud: cloudIcon,
  flux: fluxIcon,
  stream: streamIcon,
};

function AppIcon({ src }: { src: string | undefined }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return <img src={src} alt="" className="size-icon-lg shrink-0" onError={() => setFailed(true)} />;
  }

  return (
    <span
      aria-hidden="true"
      data-app-icon="placeholder"
      className="flex size-icon-lg shrink-0 items-center justify-center rounded-control bg-tertiary text-secondary"
    >
      <AppWindow className="size-icon-sm" />
    </span>
  );
}

interface AppCardProps {
  descriptor: SuiteAppDescriptor;
  state: AppState;
  isSelf: boolean;
  selfUpdate?: SelfUpdateState;
  activeOperation?: OperationSnapshot;
  platform: HostPlatform;
  /** False in a development build, where LumaCloud's own location is the Electron binary, not an install. */
  packaged: boolean;
  /** No connection: Install and Update are disabled and say why. */
  offline?: boolean;
  selected: boolean;
  selectionDisabled?: boolean;
  actionPending?: boolean;
  /** Collection shortcuts (select all, clear, delete) for keys pressed anywhere inside the card. */
  onCollectionKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  onSelect: (modifiers: SelectionModifiers) => void;
  onToggleSelect: (modifiers: SelectionModifiers) => void;
  onPrimaryAction: (action: PrimaryActionKind) => void;
  onOpen: () => void;
  onReveal: () => void;
  onOtherVersions: () => void;
  onUninstall: () => void;
  onReleaseNotes: () => void;
  onCancel: () => void;
  cancelPending?: boolean;
  /** The newest finished operation worth surfacing: a failure, or an install with an unverified publisher. */
  outcome?: OperationSnapshot;
  retryDisabled?: boolean;
  onRetryOutcome?: () => void;
  onOpenLogs?: () => void;
  onDismissOutcome?: () => void;
}

export function AppCard({
  descriptor,
  state,
  isSelf,
  selfUpdate,
  activeOperation,
  platform,
  packaged,
  offline = false,
  selected,
  selectionDisabled = false,
  actionPending = false,
  onCollectionKeyDown,
  onSelect,
  onToggleSelect,
  onPrimaryAction,
  onOpen,
  onReveal,
  onOtherVersions,
  onUninstall,
  onReleaseNotes,
  onCancel,
  cancelPending = false,
  outcome,
  retryDisabled = false,
  onRetryOutcome,
  onOpenLogs,
  onDismissOutcome,
}: AppCardProps) {
  const icon = APP_ICONS[descriptor.id];
  const primary = primaryAction(
    state,
    activeOperation ? [activeOperation] : [],
    selfUpdate,
  );
  const menu = usePointContextMenu();
  const blockedByOffline = offline && (primary.action === "install" || primary.action === "update");
  const blockedReason = blockedByOffline
    ? "Offline. Reconnect to install or update."
    : primary.action === "none" && !activeOperation
      ? unavailableReason(state, platform, selfUpdate)
      : null;
  const reasonId = `${descriptor.id}-card-reason`;
  const menuEntries: MenuEntry[] = [
    { id: "versions", label: "Other versions…", onSelect: onOtherVersions },
    ...(state.installed
      ? [
          { id: "open", label: "Open", onSelect: onOpen },
          { id: "reveal", label: revealLabel(platform), onSelect: onReveal },
        ]
      : []),
    ...(state.latest
      ? [{ id: "notes", label: "Release notes", onSelect: onReleaseNotes }]
      : []),
    ...(state.installed
      ? [
          { separator: true as const },
          {
            id: "uninstall",
            label: "Uninstall…",
            danger: true,
            onSelect: onUninstall,
          },
        ]
      : []),
  ];
  const selectionModifiers = (event: {
    shiftKey: boolean;
    metaKey: boolean;
    ctrlKey: boolean;
  }): SelectionModifiers => ({
    shiftKey: event.shiftKey,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
  });

  return (
    <Panel
      variant="raised"
      fill={false}
      role="group"
      aria-label={`${descriptor.productName}${selected ? ", selected" : ""}`}
      tabIndex={0}
      data-app={descriptor.id}
      data-selected={selected ? "true" : undefined}
      className={`cursor-pointer ${selected ? "ring-2 ring-brand ring-inset" : ""} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand`}
      onClick={(event) => {
        if (selectionDisabled) return;
        if (
          event.target instanceof Element &&
          event.target.closest("button, a, input, select, textarea")
        )
          return;
        onSelect(selectionModifiers(event));
      }}
      onKeyDown={(event) => {
        onCollectionKeyDown?.(event);
        if (event.defaultPrevented) return;
        if (selectionDisabled) return;
        if (event.target !== event.currentTarget) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        onSelect(selectionModifiers(event));
      }}
    >
      <Panel.Header divided={false}>
        <Panel.HeaderContent>
          <AppIcon key={icon} src={icon} />
          <Label.sm tone="primary" className="min-w-0 flex-1">{descriptor.productName}</Label.sm>
        </Panel.HeaderContent>
        <Panel.HeaderActions>
          <Button.Icon
            label={`${selected ? "Deselect" : "Select"} ${descriptor.productName}`}
            variant={selected ? "tinted" : "ghost"}
            pressed={selected}
            disabled={selectionDisabled}
            onClick={(event) => {
              event.stopPropagation();
              const modifiers = selectionModifiers(event);
              if (
                !modifiers.shiftKey &&
                !modifiers.metaKey &&
                !modifiers.ctrlKey
              ) {
                modifiers.ctrlKey = true;
              }
              onToggleSelect(modifiers);
            }}
          >
            {/* A check means selected; the empty ring means "can be selected". */}
            {selected ? <Check aria-hidden="true" /> : <Circle aria-hidden="true" />}
          </Button.Icon>
          {!isSelf ? (
            <>
              <Button.Icon
                label={`More actions for ${descriptor.productName}`}
                variant="ghost"
                aria-haspopup="menu"
                disabled={actionPending}
                onClick={(event) => {
                  event.stopPropagation();
                  if (event.metaKey || event.ctrlKey || event.shiftKey) return;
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
          ) : null}
        </Panel.HeaderActions>
      </Panel.Header>
      <Panel.Body padded className="flex flex-col gap-3 pt-0">
        <Paragraph.xs className="text-tertiary">
          {descriptor.summary}
        </Paragraph.xs>

        {state.installed ? (
          <p className="paragraph-xs truncate text-tertiary" title={isSelf && !packaged ? undefined : state.installed.location}>
            {isSelf && !packaged ? "Development build" : state.installed.location}
          </p>
        ) : null}

        {activeOperation ? (
          <div className="flex flex-col gap-1.5">
            <Progress
              value={activeOperation.progress.percent}
              label={operationStatusLabel(activeOperation)}
            />
            <div className="flex items-center justify-between gap-2">
              <span className="label-xs text-tertiary">
                {operationStatusLabel(activeOperation)}
              </span>
              {isCancellable(activeOperation) ? (
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={cancelPending}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (event.metaKey || event.ctrlKey || event.shiftKey)
                      return;
                    onCancel();
                  }}
                >
                  {cancelPending ? "Cancelling…" : "Cancel"}
                </Button>
              ) : null}
            </div>
          </div>
        ) : (
          <>
            <Button
              // Install/Update are the card's call to action (solid); an inert
              // button ("Not available") is an outline so a disabled state can
              // never be mistaken for a quiet enabled one.
              variant={
                primary.action === "install" || primary.action === "update"
                  ? "primary"
                  : primary.action === "none"
                    ? "outline"
                    : "tinted"
              }
              fullWidth
              aria-describedby={blockedReason ? reasonId : undefined}
              disabled={actionPending || primary.action === "none" || blockedByOffline}
              onClick={(event) => {
                event.stopPropagation();
                if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                onPrimaryAction(primary.action);
              }}
            >
              {primary.label}
            </Button>
            {blockedReason ? (
              <p id={reasonId} className="paragraph-xs text-tertiary">
                {blockedReason}
              </p>
            ) : null}
          </>
        )}

        {!activeOperation && outcome?.status === "failed" ? (
          <Banner tone="error" size="sm">
            <Banner.Icon />
            <Banner.Content>
              <Banner.Title>{failureHeadline(outcome, descriptor.productName)}</Banner.Title>
              <Banner.Description>{outcome.error ?? "The operation failed."} {failureAdvice(outcome)}</Banner.Description>
            </Banner.Content>
            <Banner.Dismiss onClick={(event) => { event.stopPropagation(); onDismissOutcome?.(); }} />
            <Banner.Actions>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={retryDisabled}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRetryOutcome?.();
                  }}
                >
                  Retry
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenLogs?.();
                  }}
                >
                  Open logs
                </Button>
            </Banner.Actions>
          </Banner>
        ) : null}
        {!activeOperation && outcome?.status === "done" ? (
          <Paragraph.xs className="text-warning">
            {outcome.verification?.message ?? "Unverified publisher."}
          </Paragraph.xs>
        ) : null}
      </Panel.Body>
    </Panel>
  );
}
