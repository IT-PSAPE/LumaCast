// Pure, renderer-side view logic: how a suite app's state, an operation, or
// LumaCloud's own self-update state reads as UI copy. Nothing here touches
// the DOM, the api, or React — screens and components call these to turn
// contract data into labels, and tests exercise them directly.
import { formatBytes } from "@lumacast/kernel";
import {
  compareVersions,
  isValidVersion,
  suiteApp,
  type AppRelease,
  type AppState,
  type HostPlatform,
  type SuiteAppId,
  type VersionScheme,
} from "@lumacast/suite";
import {
  UNSIGNED_REFUSAL,
  type OperationSnapshot,
  type OperationStatus,
  type SelfUpdateState,
} from "../shared/desktop-api";

/** The apps the Apps screen lists, in registry order. LumaCloud's own version and update are in the status bar. */
export function companionApps(apps: readonly AppState[]): AppState[] {
  return apps.filter((state) => state.app !== "cloud");
}

/**
 * Companion apps with a newer release that nothing is working on yet: what
 * "Update N Apps" in the header runs, one after another.
 */
export function updatableApps(
  apps: readonly AppState[],
  operations: readonly OperationSnapshot[],
): AppState[] {
  return apps.filter(
    (state) =>
      state.status === "update-available" &&
      state.latest !== null &&
      !activeOperationFor(state.app, operations),
  );
}

const ACTIVE_OPERATION_STATUSES: ReadonlySet<OperationStatus> = new Set([
  "queued",
  "downloading",
  "verifying",
  "closing",
  "installing",
  "removing",
]);

const OPERATION_STATUS_WORDS: Record<OperationStatus, string> = {
  queued: "Queued",
  downloading: "Downloading",
  verifying: "Verifying",
  closing: "Closing",
  installing: "Installing",
  removing: "Removing",
  done: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

export type PrimaryActionKind = "install" | "update" | "open" | "none";

export interface PrimaryAction {
  label: string;
  action: PrimaryActionKind;
}

/** The newest, still-active (non-terminal) operation queued for `app`, if any. */
export function activeOperationFor(
  app: SuiteAppId,
  operations: readonly OperationSnapshot[],
): OperationSnapshot | undefined {
  return operations.find(
    (operation) =>
      operation.app === app && ACTIVE_OPERATION_STATUSES.has(operation.status),
  );
}

/** Whether an operation can still be cancelled (before bytes start moving, or while they still are). */
export function isCancellable(
  operation: OperationSnapshot | null | undefined,
): boolean {
  return operation?.status === "queued" || operation?.status === "downloading";
}

/** The inline progress line shown under an operation's bar. */
export function operationStatusLabel(operation: OperationSnapshot): string {
  const word = OPERATION_STATUS_WORDS[operation.status] ?? operation.status;
  if (operation.status !== "downloading") return word;

  const percent = operation.progress.percent;
  if (operation.progress.reconnecting) return percent === null ? "Reconnecting" : `Reconnecting · ${Math.round(percent)}%`;
  const parts = [percent === null ? word : `${word} ${Math.round(percent)}%`];
  const rate = formatRate(operation.progress.bytesPerSecond);
  if (rate) parts.push(rate);
  return parts.join(" · ");
}

/** Installed companions can launch without a catalog response. */
export function primaryAction(
  state: AppState,
  operations: readonly OperationSnapshot[],
  /** False until the first catalog arrives, when nothing is known about any release. */
  catalogLoaded = true,
): PrimaryAction {
  const active = activeOperationFor(state.app, operations);
  if (active) {
    return { label: operationStatusLabel(active), action: "none" };
  }

  switch (state.status) {
    case "not-installed":
      if (!catalogLoaded) return { label: "Install", action: "none" };
      // Nothing published yet: the catalog has no artifact to install.
      return state.latest
        ? { label: "Install", action: "install" }
        : { label: "Coming Soon", action: "none" };
    case "update-available":
      return {
        label: state.latest ? `Update to ${state.latest.version}` : "Update",
        action: "update",
      };
    case "up-to-date":
    case "ahead":
    case "unknown":
      return { label: "Open Application", action: "open" };
  }
}

/** Whether a card can be ticked in select mode: a released or installed app. */
export function isSelectable(state: AppState): boolean {
  return state.latest !== null || state.installed !== null;
}

/** `"12.3 MB/s"`, or `""` for an unknown/zero rate (callers omit the segment). */
export function formatRate(bytesPerSecond: number | null): string {
  if (
    bytesPerSecond === null ||
    !Number.isFinite(bytesPerSecond) ||
    bytesPerSecond <= 0
  )
    return "";
  return `${formatBytes(bytesPerSecond)}/s`;
}

const MINUTE = 60;
const HOUR = MINUTE * 60;
const DAY = HOUR * 24;
const MONTH = DAY * 30;
const YEAR = DAY * 365;

function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

/** `null -> "Never"`; otherwise the coarsest unit that reads naturally. */
export function formatRelativeTime(
  iso: string | null,
  now: Date | number = Date.now(),
): string {
  if (!iso) return "Never";

  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return "Never";

  const nowMs = now instanceof Date ? now.getTime() : now;
  const diffSeconds = Math.floor((nowMs - then) / 1000);
  if (diffSeconds < 45) return "just now";
  if (diffSeconds < HOUR)
    return plural(Math.round(diffSeconds / MINUTE), "minute");
  if (diffSeconds < DAY) return plural(Math.round(diffSeconds / HOUR), "hour");
  if (diffSeconds < MONTH) return plural(Math.round(diffSeconds / DAY), "day");
  if (diffSeconds < YEAR)
    return plural(Math.round(diffSeconds / MONTH), "month");
  return plural(Math.round(diffSeconds / YEAR), "year");
}

/**
 * A version's button in the Versions dialog, or null for the installed one
 * (marked "Installed" instead). The newest release is the dialog's call to
 * action (Install, or Update when an older version is installed); every
 * other version reads "Install This Version".
 */
export function versionAction(
  release: AppRelease,
  installedVersion: string | null,
  isLatest: boolean,
  scheme: VersionScheme = "semver",
): { label: string; emphasis: boolean } | null {
  // As in the install queue, an unknown file version cannot establish an upgrade.
  if (!installedVersion || !isValidVersion(installedVersion, scheme)) {
    return isLatest ? { label: "Install", emphasis: true } : { label: "Install This Version", emphasis: false };
  }
  const comparison = compareVersions(release.version, installedVersion, scheme);
  if (comparison === 0) return null;
  if (isLatest && comparison > 0) return { label: "Update", emphasis: true };
  return { label: "Install This Version", emphasis: false };
}

/** "18 Dec 2026": a release's publish date. */
export function formatReleaseDate(iso: string | null): string | null {
  if (!iso) return null;
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) return null;
  return new Date(time).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/** The platform-appropriate wording for revealing an installed app's location. */
export function revealLabel(platform: HostPlatform): string {
  switch (platform) {
    case "darwin":
      return "Show in Finder";
    case "win32":
      return "Show in Explorer";
    case "linux":
      return "Show in Files";
    default:
      return "Show in Files";
  }
}

const KIND_VERB: Record<OperationSnapshot["kind"], string> = {
  install: "install",
  update: "update",
  downgrade: "downgrade",
  uninstall: "removal",
};

/** "Could not install LumaCast 1.2.0" — the headline of a failed operation. */
export function failureHeadline(operation: OperationSnapshot, productName: string): string {
  if (operation.errorCode === "user-data") return `Could not delete ${productName}'s data`;
  const what = operation.kind === "uninstall" ? `remove ${productName}` : `${operation.kind} ${productName} ${operation.version}`;
  return `Could not ${what}`;
}

/** What the user should do about a failed operation, when the cause is known. */
export function failureAdvice(operation: OperationSnapshot): string | null {
  switch (operation.errorCode) {
    case "app-running":
      return "Quit the app, then retry.";
    case "signature":
      return "The release could not be verified as published by LumaCast, so nothing was installed.";
    case "user-data":
      return "The app itself was removed.";
    case "network":
      return operation.progress.transferred > 0 ? "Retry continues where the download stopped." : null;
    case "disk-full":
      return "Free up some space, then retry.";
    case "untrusted-url":
      return "The release points somewhere LumaCloud does not download from.";
    default:
      return null;
  }
}

/** The publisher line for a checked artifact; null before the check ran. */
export function verificationLabel(operation: OperationSnapshot): string | null {
  const verification = operation.verification;
  if (!verification) return null;
  switch (verification.trust) {
    case "verified":
      return `Verified publisher ${verification.signer ?? ""}`.trim();
    case "signed":
      return `Signed by ${verification.signer ?? "an unknown publisher"}`;
    case "unverified":
      return "Unverified publisher";
  }
}

/** One message shown as an icon beside the button it belongs to, with the details in its tooltip. */
export interface Notice {
  tone: "error" | "warning" | "info";
  title: string;
  detail: string | null;
}

/** Whether what is on disk now already answers `operation`, however it ended. */
function isAnswered(operation: OperationSnapshot, installedVersion: string | null): boolean {
  if (operation.kind === "uninstall") return installedVersion === null && operation.errorCode !== "user-data";
  if (operation.status !== "failed") return installedVersion !== operation.version;
  const scheme = suiteApp(operation.app).versionScheme;
  if (!installedVersion || ![installedVersion, operation.version].every((version) => isValidVersion(version, scheme))) return false;
  const difference = compareVersions(installedVersion, operation.version, scheme);
  return operation.kind === "downgrade" ? difference === 0 : difference >= 0;
}

/**
 * The newest finished operation for `state` (operations are newest first), when
 * it is worth surfacing on the card: a failure, or a completed install whose
 * publisher could not be verified. It goes once the disk says otherwise: the app
 * that could not be removed is gone with the data it should take along, or the version that failed, or a newer one,
 * is installed.
 */
export function latestOutcomeFor(
  state: AppState,
  operations: readonly OperationSnapshot[],
): OperationSnapshot | undefined {
  const latest = operations.find((operation) => operation.app === state.app);
  if (!latest || isAnswered(latest, state.installed?.version ?? null)) return undefined;
  if (latest.status === "failed") return latest;
  if (latest.status === "done" && latest.verification?.trust === "unverified") return latest;
  return undefined;
}

export function outcomeNotice(operation: OperationSnapshot, productName: string): Notice {
  if (operation.status !== "failed") {
    return {
      tone: "info",
      title: `${productName} isn't signed yet`,
      detail: "This is expected for now. The download matched its published release.",
    };
  }
  return {
    tone: "error",
    title: failureHeadline(operation, productName),
    detail: [operation.error ?? "The operation failed.", failureAdvice(operation)].filter(Boolean).join(" "),
  };
}

function isUnsignedRefusal(selfUpdate: SelfUpdateState): boolean {
  return selfUpdate.status === "error" && UNSIGNED_REFUSAL.test(selfUpdate.error ?? "");
}

export type SelfUpdateAction = "check" | "download" | "open-download-page" | "restart";

export interface SelfUpdateView {
  label: string;
  /** What the label does when it is a button; null for plain text. */
  action: SelfUpdateAction | null;
  busy?: boolean;
  /** Spoken when the label alone does not say it to a screen reader. */
  announcement?: string;
}

/** LumaCloud's own update, as the one state or button beside its version in the status bar. */
export function selfUpdateView(selfUpdate: SelfUpdateState): SelfUpdateView {
  const { status, availableVersion, percent } = selfUpdate;
  switch (status) {
    case "unavailable":
      return { label: "Development build", action: null };
    case "idle":
      return { label: "Check for Updates", action: "check" };
    case "checking":
      return { label: "Checking…", action: null, busy: true };
    case "up-to-date":
      return { label: "Up to date", action: null };
    case "available":
      return { label: "Download Update", action: "download", announcement: `LumaCloud ${availableVersion ?? "update"} is available.` };
    case "downloading":
      return {
        label: percent === null ? "Downloading update" : `Downloading update ${Math.round(percent)}%`,
        action: null,
        busy: true,
        announcement: "Downloading LumaCloud update.",
      };
    case "ready":
      return { label: "Restart to Update", action: "restart", announcement: `LumaCloud ${availableVersion ?? "update"} is ready. Restart to update.` };
    case "error":
      if (!availableVersion) return { label: "Check for Updates", action: "check" };
      return isUnsignedRefusal(selfUpdate)
        ? { label: "Open Download Page", action: "open-download-page" }
        : { label: "Download Update", action: "download" };
  }
}

/** electron-updater reports a lost connection as Chromium's bare error code. */
function selfUpdateDetail(error: string | null): string | null {
  // It also appends the whole HTTP response below the first line.
  const line = error?.split("\n")[0] ?? null;
  const code = /net::ERR_(\w+)/.exec(line ?? "")?.[1];
  if (!code) return line;
  return code.startsWith("CERT_")
    ? "LumaCloud could not verify GitHub's identity. This network may be inspecting secure connections."
    : "LumaCloud could not reach GitHub. Check the internet connection.";
}

/** What went wrong with LumaCloud's own update. */
export function selfUpdateNotice(selfUpdate: SelfUpdateState): Notice | null {
  if (selfUpdate.status !== "error") return null;
  if (isUnsignedRefusal(selfUpdate)) {
    return {
      tone: "info",
      title: "LumaCloud can't update itself yet",
      detail: "It isn't signed yet, which macOS needs for this. Download the new version instead.",
    };
  }
  return {
    tone: "error",
    title: selfUpdate.availableVersion ? `Could not update LumaCloud to ${selfUpdate.availableVersion}` : "Could not check for LumaCloud updates",
    detail: selfUpdateDetail(selfUpdate.error),
  };
}

/**
 * One sentence for the screen-reader live region when an operation changes
 * status. Progress ticks are not announced; only the transitions are.
 */
export function operationAnnouncement(operation: OperationSnapshot, productName: string): string {
  const verb = KIND_VERB[operation.kind];
  switch (operation.status) {
    case "queued":
      return `${productName} ${verb} queued.`;
    case "downloading":
      return `Downloading ${productName} ${operation.version}.`;
    case "verifying":
      return `Verifying ${productName} ${operation.version}.`;
    case "closing":
      return `Closing ${productName}.`;
    case "installing":
      return `Installing ${productName} ${operation.version}.`;
    case "removing":
      return `Removing ${productName}.`;
    case "done":
      return `${productName} ${verb} finished.`;
    case "cancelled":
      return `${productName} ${verb} cancelled.`;
    case "failed":
      return `${productName} ${verb} failed. ${operation.error ?? ""}`.trim();
  }
}

const ACTIVE_TITLE: Record<OperationSnapshot["kind"], (product: string, version: string) => string> = {
  install: (product, version) => `Installing ${product} ${version}`,
  update: (product, version) => `Updating ${product} to ${version}`,
  downgrade: (product, version) => `Moving ${product} to ${version}`,
  uninstall: (product) => `Removing ${product}`,
};

const DONE_TITLE: Record<OperationSnapshot["kind"], (product: string, version: string) => string> = {
  install: (product, version) => `Installed ${product} ${version}`,
  update: (product, version) => `Updated ${product} to ${version}`,
  downgrade: (product, version) => `Moved ${product} to ${version}`,
  uninstall: (product) => `Removed ${product}`,
};

const STOPPED_TITLE: Record<OperationSnapshot["kind"], (product: string, version: string) => string> = {
  install: (product, version) => `Stopped installing ${product} ${version}`,
  update: (product, version) => `Stopped updating ${product} to ${version}`,
  downgrade: (product, version) => `Stopped moving ${product} to ${version}`,
  uninstall: (product) => `Stopped removing ${product}`,
};

/** One Activity row's title: what is running, what ran, or what failed. */
export function activityTitle(operation: OperationSnapshot, productName: string): string {
  if (ACTIVE_OPERATION_STATUSES.has(operation.status)) return ACTIVE_TITLE[operation.kind](productName, operation.version);
  if (operation.status === "failed") return failureHeadline(operation, productName);
  if (operation.status === "cancelled") return STOPPED_TITLE[operation.kind](productName, operation.version);
  return DONE_TITLE[operation.kind](productName, operation.version);
}

function startOfDay(time: number): number {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** The Activity group an event falls in: "Today", "Yesterday", or its date ("10 Dec 2026"). */
export function activityDay(iso: string, now: Date | number = Date.now()): string {
  const then = new Date(iso).getTime();
  const nowMs = now instanceof Date ? now.getTime() : now;
  const days = Math.round((startOfDay(nowMs) - startOfDay(then)) / (DAY * 1000));
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return new Date(then).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/** "10:02": the time an Activity row happened, in the person's own clock. */
export function activityTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** "LumaCast", "LumaCast and Lumaflux", "LumaCast, Lumaflux and LumaCloud". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** "1 app", "2 apps": a count as part of a sentence. */
export function appCount(count: number): string {
  return `${count} app${count === 1 ? "" : "s"}`;
}

/** The header's line in select mode: "No apps selected", "2 apps selected". */
export function selectionSentence(count: number): string {
  return count === 0 ? "No apps selected" : `${appCount(count)} selected`;
}
