import { Check, Circle, MoreHorizontal } from "lucide-react";
import type { SelectionModifiers } from "@lumacast/selection";
import {
  Badge,
  Banner,
  Panel,
  PointContextMenu,
  Paragraph,
  Progress,
  Button,
  usePointContextMenu,
  type MenuEntry,
  type StatusTone,
} from "@lumacast/ui";
import type {
  AppState,
  AppStatus,
  HostPlatform,
  SuiteAppDescriptor,
} from "@lumacast/suite";
import type {
  OperationSnapshot,
  SelfUpdateState,
} from "../../shared/desktop-api";
import {
  failureAdvice,
  failureHeadline,
  isCancellable,
  operationStatusLabel,
  primaryAction,
  revealLabel,
  statusLabel,
  type PrimaryActionKind,
} from "../presentation";

const STATUS_TONE: Record<AppStatus, StatusTone> = {
  "not-installed": "neutral",
  "up-to-date": "success",
  "update-available": "brand",
  ahead: "neutral",
  unknown: "neutral",
};

interface AppCardProps {
  descriptor: SuiteAppDescriptor;
  state: AppState;
  isSelf: boolean;
  selfUpdate?: SelfUpdateState;
  activeOperation?: OperationSnapshot;
  platform: HostPlatform;
  selected: boolean;
  selectionDisabled?: boolean;
  actionPending?: boolean;
  onSelect: (modifiers: SelectionModifiers) => void;
  onToggleSelect: (modifiers: SelectionModifiers) => void;
  onPrimaryAction: (action: PrimaryActionKind) => void;
  onOpen: () => void;
  onReveal: () => void;
  onOtherVersions: () => void;
  onUninstall: () => void;
  onReleaseNotes: () => void;
  onCancel: () => void;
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
  selected,
  selectionDisabled = false,
  actionPending = false,
  onSelect,
  onToggleSelect,
  onPrimaryAction,
  onOpen,
  onReveal,
  onOtherVersions,
  onUninstall,
  onReleaseNotes,
  onCancel,
  outcome,
  retryDisabled = false,
  onRetryOutcome,
  onOpenLogs,
  onDismissOutcome,
}: AppCardProps) {
  const primary = primaryAction(
    state,
    activeOperation ? [activeOperation] : [],
    selfUpdate,
  );
  const menu = usePointContextMenu();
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
        if (selectionDisabled) return;
        if (event.target !== event.currentTarget) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        onSelect(selectionModifiers(event));
      }}
    >
      <Panel.Header divided={false}>
        <Panel.HeaderTitle>{descriptor.productName}</Panel.HeaderTitle>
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
                label="More actions"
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
                <MoreHorizontal />
              </Button.Icon>
              <PointContextMenu
                open={menu.open}
                position={menu.position}
                entries={menuEntries}
                label="More actions"
                onClose={menu.close}
              />
            </>
          ) : null}
        </Panel.HeaderActions>
      </Panel.Header>
      <Panel.Body scroll={false} padded className="flex flex-col gap-3 pt-0">
        <Paragraph.xs className="text-tertiary">
          {descriptor.summary}
        </Paragraph.xs>

        <Badge tone={STATUS_TONE[state.status]}>{statusLabel(state)}</Badge>

        {state.installed ? (
          <Paragraph.xs className="truncate text-tertiary">
            {state.installed.location}
          </Paragraph.xs>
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
                  onClick={(event) => {
                    event.stopPropagation();
                    if (event.metaKey || event.ctrlKey || event.shiftKey)
                      return;
                    onCancel();
                  }}
                >
                  Cancel
                </Button>
              ) : null}
            </div>
          </div>
        ) : (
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
            disabled={actionPending || primary.action === "none"}
            onClick={(event) => {
              event.stopPropagation();
              if (event.metaKey || event.ctrlKey || event.shiftKey) return;
              onPrimaryAction(primary.action);
            }}
          >
            {primary.label}
          </Button>
        )}

        {!activeOperation && outcome?.status === "failed" ? (
          <Banner
            tone="error"
            size="sm"
            title={failureHeadline(outcome, descriptor.productName)}
            onDismiss={onDismissOutcome}
            action={
              <span className="flex gap-1">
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
              </span>
            }
          >
            {outcome.error ?? "The operation failed."} {failureAdvice(outcome)}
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
