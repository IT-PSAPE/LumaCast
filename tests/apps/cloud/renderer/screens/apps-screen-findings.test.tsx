import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMockApi } from "../../../../../apps/cloud/renderer/mock-api";
import { useSuite } from "../../../../../apps/cloud/renderer/hooks/use-suite";
import { AppsScreen } from "../../../../../apps/cloud/renderer/screens/apps-screen";
import { UpdatesScreen } from "../../../../../apps/cloud/renderer/screens/updates-screen";
import { SettingsScreen } from "../../../../../apps/cloud/renderer/screens/settings-screen";
import { useManagedActionOwner } from "../../../../../apps/cloud/renderer/hooks/use-cloud-actions";
import { useOperationCancellation } from "../../../../../apps/cloud/renderer/hooks/use-operation-cancellation";
import { useCloudStore } from "../../../../../apps/cloud/renderer/hooks/use-cloud-store";
import type { CloudDesktopAPI } from "../../../../../apps/cloud/shared/desktop-api";
import type { OperationSnapshot, SuiteOverview } from "../../../../../apps/cloud/shared/desktop-api";
import { buildOperation } from "../../fixtures/operation";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Harness({ api, online = true, screen: which = "apps" }: { api: CloudDesktopAPI; online?: boolean; screen?: "apps" | "updates" }) {
  const { overview, operations, refresh, store } = useSuite(api);
  const actions = useManagedActionOwner(store, operations);
  const cancellation = useOperationCancellation(api, operations, actions);
  if (!overview) return null;
  return which === "apps" ? (
    <AppsScreen overview={overview} operations={operations} api={api} refresh={refresh} actions={actions} cancellation={cancellation} online={online} />
  ) : (
    <UpdatesScreen overview={overview} operations={operations} api={api} actions={actions} cancellation={cancellation} online={online} />
  );
}

function StaticUpdates({ api, overview, operations = [] }: { api: CloudDesktopAPI; overview: SuiteOverview; operations?: OperationSnapshot[] }) {
  const actions = useManagedActionOwner(useCloudStore(api), operations);
  const cancellation = useOperationCancellation(api, operations, actions);
  return <UpdatesScreen overview={overview} operations={operations} api={api} actions={actions} cancellation={cancellation} />;
}

describe("Cloud rendered findings", () => {
  it("names each card's More actions button after its app", async () => {
    render(<Harness api={createMockApi()} />);
    await screen.findByText("LumaCast");
    const catalog = screen.getByRole("toolbar", { name: "Catalog" });
    expect(within(catalog).getByRole("button", { name: "Refresh" }).tabIndex).toBe(0);
    const names = screen.getAllByRole("button", { name: /^More actions for / }).map((button) => button.getAttribute("aria-label"));
    expect(names).toEqual(expect.arrayContaining(["More actions for LumaCast", "More actions for Lumaflux"]));
    expect(new Set(names).size).toBe(names.length);
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  });

  it("explains why an app with no release cannot be installed", async () => {
    render(<Harness api={createMockApi()} />);
    const stream = await screen.findByRole("group", { name: "LumaChord" });
    expect(within(stream).getByRole("button", { name: "Not available" })).toBeDisabled();
    expect(within(stream).getByText("Not released for macOS yet.")).toBeInTheDocument();
    expect(within(stream).getByRole("button", { name: "Not available" })).toHaveAccessibleDescription("Not released for macOS yet.");
  });

  it("shows LumaCloud's own card as a development build, not a dev Electron path", async () => {
    render(<Harness api={createMockApi()} />);
    const cloud = await screen.findByRole("group", { name: "LumaCloud" });
    expect(within(cloud).getByText("Development build")).toBeInTheDocument();
    expect(within(cloud).queryByText(/Electron|\.app/)).toBeNull();
  });

  it("disables Install and Update when offline and says why; other actions stay available", async () => {
    render(<Harness api={createMockApi()} online={false} />);
    const lumacast = await screen.findByRole("group", { name: "LumaCast" });
    const update = within(lumacast).getByRole("button", { name: "Update" });
    expect(update).toBeDisabled();
    expect(update).toHaveAccessibleDescription("Offline. Reconnect to install or update.");
    fireEvent.click(within(lumacast).getByRole("button", { name: "Select LumaCast" }));
    expect(await screen.findByRole("button", { name: /^Install or Update/ })).toBeDisabled();
    expect(screen.getByText("Offline: reconnect to install or update.")).toBeInTheDocument();
  });

  it("enables Update again when online", async () => {
    render(<Harness api={createMockApi()} online />);
    const lumacast = await screen.findByRole("group", { name: "LumaCast" });
    await waitFor(() => expect(within(lumacast).getByRole("button", { name: "Update" })).toBeEnabled());
  });

  it("disables updating on the Updates screen offline", async () => {
    render(<Harness api={createMockApi()} online={false} screen="updates" />);
    expect(await screen.findByText("Offline. Reconnect to install updates.")).toBeInTheDocument();
    for (const button of screen.getAllByRole("button", { name: /^Update/ })) expect(button).toBeDisabled();
  });

  it("puts the selection bar after the grid so selecting never moves a card, and keeps it sticky", async () => {
    render(<Harness api={createMockApi()} />);
    const grid = await screen.findByRole("group", { name: "Apps" });
    expect(screen.queryByRole("toolbar", { name: "Selected apps" })).toBeNull();
    fireEvent.click(within(grid).getByRole("button", { name: "Select LumaCast" }));
    const bar = await screen.findByRole("toolbar", { name: "Selected apps" });
    expect(grid.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bar.parentElement?.className).toContain("sticky");
  });

  it("uses one roving sequence for the selected-app management actions", async () => {
    render(<Harness api={createMockApi()} />);
    const grid = await screen.findByRole("group", { name: "Apps" });
    fireEvent.click(within(grid).getByRole("button", { name: "Select LumaCast" }));

    const toolbar = await screen.findByRole("toolbar", { name: "Selected apps" });
    const update = within(toolbar).getByRole("button", { name: "Install or Update (1)" });
    const uninstall = within(toolbar).getByRole("button", { name: "Uninstall (1)" });
    const clear = within(toolbar).getByRole("button", { name: "Clear" });
    expect(update.tabIndex).toBe(0);
    expect(uninstall.tabIndex).toBe(-1);
    expect(clear.tabIndex).toBe(-1);

    update.focus();
    fireEvent.keyDown(update, { key: "ArrowRight", code: "ArrowRight" });
    await act(async () => {});
    expect(uninstall).toHaveFocus();
    fireEvent.keyDown(uninstall, { key: "ArrowRight", code: "ArrowRight" });
    await act(async () => {});
    expect(clear).toHaveFocus();
  });

  it("skips an offline bulk action in the selected-app toolbar", async () => {
    render(<Harness api={createMockApi()} online={false} />);
    const grid = await screen.findByRole("group", { name: "Apps" });
    fireEvent.click(within(grid).getByRole("button", { name: "Select LumaCast" }));

    const toolbar = await screen.findByRole("toolbar", { name: "Selected apps" });
    const update = within(toolbar).getByRole("button", { name: "Install or Update (1)" });
    const uninstall = within(toolbar).getByRole("button", { name: "Uninstall (1)" });
    const clear = within(toolbar).getByRole("button", { name: "Clear" });
    expect(update).toBeDisabled();
    expect(update.tabIndex).toBe(-1);
    expect(uninstall.tabIndex).toBe(0);

    uninstall.focus();
    fireEvent.keyDown(uninstall, { key: "ArrowRight", code: "ArrowRight" });
    await act(async () => {});
    expect(clear).toHaveFocus();
  });

  it("keeps Update apps in the Updates toolbar's roving sequence", async () => {
    const api = createMockApi();
    const overview = await api.overview();
    overview.apps.find((state) => state.app === "flux")!.status = "update-available";
    render(<StaticUpdates api={api} overview={overview} />);
    const updateApps = await screen.findByRole("button", { name: "Update apps" });
    expect(updateApps.closest('[role="toolbar"]')).toHaveAccessibleName("Updates");
    expect(updateApps.tabIndex).toBe(0);
  });

  it("keeps Cloud restart explicit and outside companion bulk updates", async () => {
    const api = createMockApi();
    await api.grant("cast");
    await api.grant("flux");
    const overview = await api.overview();
    overview.apps.find((state) => state.app === "flux")!.status = "update-available";
    overview.selfUpdate = { ...overview.selfUpdate, status: "available", availableVersion: "0.1.1" };
    const install = vi.spyOn(api, "install").mockImplementation(async (app) =>
      buildOperation({ id: `queued-${app}`, app, kind: "update", status: "queued" }),
    );
    const installSelfUpdate = vi.spyOn(api, "installSelfUpdate");
    render(<StaticUpdates api={api} overview={overview} />);

    fireEvent.click(await screen.findByRole("button", { name: "Update apps" }));

    await waitFor(() => expect(install).toHaveBeenCalledTimes(2));
    expect(install.mock.calls.map(([app]) => app)).toEqual(["cast", "flux"]);
    expect(installSelfUpdate).not.toHaveBeenCalled();
    const updateAndRestart = screen.getByRole("button", { name: "Update & Restart" });
    expect(updateAndRestart).toBeEnabled();
    fireEvent.click(updateAndRestart);
    expect(installSelfUpdate).toHaveBeenCalledOnce();
  });

  it("ignores Cloud catalog updates and keeps its separate self-update action", async () => {
    const api = createMockApi();
    await api.grant("cast");
    await api.grant("flux");
    const overview = await api.overview();
    overview.apps.find((state) => state.app === "flux")!.status = "update-available";
    overview.apps.find((state) => state.app === "cloud")!.status = "update-available";
    overview.selfUpdate = { ...overview.selfUpdate, status: "available", availableVersion: "0.1.1" };
    const install = vi.spyOn(api, "install").mockImplementation(async (app) =>
      buildOperation({ id: `queued-${app}`, app, kind: "update", status: "queued" }),
    );
    const installSelfUpdate = vi.spyOn(api, "installSelfUpdate");
    render(<StaticUpdates api={api} overview={overview} />);

    fireEvent.click(await screen.findByRole("button", { name: "Update apps" }));

    await waitFor(() => expect(install).toHaveBeenCalledTimes(2));
    expect(install.mock.calls.map(([app]) => app)).toEqual(["cast", "flux"]);
    expect(installSelfUpdate).not.toHaveBeenCalled();
    expect(screen.queryByText("Allow LumaCloud to manage LumaCloud?")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Update & Restart" }));
    expect(installSelfUpdate).toHaveBeenCalledOnce();
  });

  it("keeps a ready Cloud restart separate while bulk updates remain companion-only", async () => {
    const api = createMockApi();
    await api.grant("cast");
    await api.grant("flux");
    const overview = await api.overview();
    overview.apps.find((state) => state.app === "flux")!.status = "update-available";
    overview.selfUpdate = { ...overview.selfUpdate, status: "ready", availableVersion: "0.1.1" };
    const install = vi.spyOn(api, "install").mockImplementation(async (app) =>
      buildOperation({ id: `queued-${app}`, app, kind: "update", status: "queued" }),
    );
    const installSelfUpdate = vi.spyOn(api, "installSelfUpdate");
    render(<StaticUpdates api={api} overview={overview} />);

    fireEvent.click(await screen.findByRole("button", { name: "Update apps" }));

    await waitFor(() => expect(install).toHaveBeenCalledTimes(2));
    expect(installSelfUpdate).not.toHaveBeenCalled();
    const restart = screen.getByRole("button", { name: "Restart to Update" });
    expect(restart).toBeEnabled();
    fireEvent.click(restart);
    expect(installSelfUpdate).toHaveBeenCalledOnce();
  });

  it("shows Cloud download progress while keeping the bulk action scoped to apps", async () => {
    const api = createMockApi();
    const overview = await api.overview();
    overview.apps.find((state) => state.app === "flux")!.status = "update-available";
    overview.selfUpdate = { ...overview.selfUpdate, status: "downloading", availableVersion: "0.1.1", percent: 42 };
    render(<StaticUpdates api={api} overview={overview} />);

    expect(await screen.findByRole("progressbar", { name: "Downloading LumaCloud update" })).toBeInTheDocument();
    expect(screen.getByText("Downloading 42%")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Update apps" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Update & Restart" })).toBeNull();
  });

  it("shows active update progress and excludes that app from the bulk action", async () => {
    const api = createMockApi();
    const overview = await api.overview();
    overview.apps.find((state) => state.app === "flux")!.status = "update-available";
    const operation = buildOperation({
      id: "cast-download",
      app: "cast",
      kind: "update",
      status: "downloading",
      progress: { transferred: 5, total: 10, percent: 50, bytesPerSecond: 100 },
    });
    render(<StaticUpdates api={api} overview={overview} operations={[operation]} />);

    expect(await screen.findByRole("progressbar", { name: "LumaCast: Downloading 50% · 100 B/s" })).toBeInTheDocument();
    expect(screen.getByText("Downloading 50%")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Update apps" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Update" })).toHaveLength(1);
  });

  it("routes Updates-screen cancellation through the shared operation handler", async () => {
    const api = createMockApi();
    const overview = await api.overview();
    const operation = buildOperation({
      id: "updates-screen-cancel",
      app: "cast",
      kind: "update",
      status: "downloading",
      progress: { transferred: 5, total: 10, percent: 50, bytesPerSecond: 100 },
    });
    const cancel = vi.spyOn(api, "cancel").mockResolvedValue();
    render(<StaticUpdates api={api} overview={overview} operations={[operation]} />);

    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(cancel).toHaveBeenCalledWith(operation.id));
  });

  it("returns focus to the first selected card after Clear", async () => {
    render(<Harness api={createMockApi()} />);
    const grid = await screen.findByRole("group", { name: "Apps" });
    fireEvent.click(within(grid).getByRole("button", { name: "Select LumaCast" }));
    fireEvent.click(await screen.findByRole("button", { name: "Clear" }));
    await waitFor(() => expect(screen.queryByRole("toolbar", { name: "Selected apps" })).toBeNull());
    expect(document.activeElement).toBe(within(grid).getByRole("group", { name: "LumaCast" }));
  });

  it("clears the selection with Escape from a card button (shortcut handled on the card)", async () => {
    render(<Harness api={createMockApi()} />);
    const grid = await screen.findByRole("group", { name: "Apps" });
    const select = within(grid).getByRole("button", { name: "Select LumaCast" });
    fireEvent.click(select);
    fireEvent.keyDown(await screen.findByRole("button", { name: "Deselect LumaCast" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("toolbar", { name: "Selected apps" })).toBeNull());
  });

  it("keeps the status chip's words on the primary text colour (AA on its tint) with the tone in a dot", async () => {
    render(<Harness api={createMockApi()} />);
    const lumacast = await screen.findByRole("group", { name: "LumaCast" });
    const chip = within(lumacast).getByText(/^Update available/);
    expect(chip.className).toContain("text-primary");
    expect(chip.className).not.toMatch(/text-brand\b/);
  });
});

describe("Cloud Settings hierarchy", () => {
  it("groups the two update switches under one heading, with row-sized (not heading-sized) labels", async () => {
    const api = createMockApi();
    const overview = await api.overview();
    render(<SettingsScreen overview={overview} api={api} />);
    expect(screen.getByRole("heading", { name: "Updates" })).toBeInTheDocument();
    const launch = screen.getByRole("switch", { name: "Check for updates on launch" });
    const caption = screen.getByText("Check for updates on launch");
    expect(caption.className).toContain("label-sm");
    expect(launch).toHaveAccessibleName("Check for updates on launch");
    expect(screen.queryByRole("heading", { name: "Check for updates on launch" })).toBeNull();
  });
});
