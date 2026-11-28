import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { buildOperation } from "../../fixtures/operation";
import { createMockApi } from "../../../../../apps/cloud/renderer/mock-api";
import { useSuite } from "../../../../../apps/cloud/renderer/hooks/use-suite";
import { AppsScreen } from "../../../../../apps/cloud/renderer/screens/apps-screen";
import { useManagedActionOwner } from "../../../../../apps/cloud/renderer/hooks/use-cloud-actions";
import { useOperationCancellation } from "../../../../../apps/cloud/renderer/hooks/use-operation-cancellation";
import { useCloudStore } from "../../../../../apps/cloud/renderer/hooks/use-cloud-store";
import type { CloudDesktopAPI } from "../../../../../apps/cloud/shared/desktop-api";
import type { OperationSnapshot } from "../../../../../apps/cloud/shared/desktop-api";
import type { SuiteOverview } from "../../../../../apps/cloud/shared/desktop-api";
import type { SuiteAppId } from "@lumacast/suite";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Harness({ api }: { api: CloudDesktopAPI }) {
  const { overview, operations, refresh, store } = useSuite(api);
  const actions = useManagedActionOwner(store, operations);
  const cancellation = useOperationCancellation(api, operations, actions);
  if (!overview) return null;
  return (
    <AppsScreen
      overview={overview}
      operations={operations}
      api={api}
      refresh={refresh}
      actions={actions}
      cancellation={cancellation}
    />
  );
}

function StaticApps({ api, overview, operations }: { api: CloudDesktopAPI; overview: SuiteOverview; operations: OperationSnapshot[] }) {
  const actions = useManagedActionOwner(useCloudStore(api), operations);
  const cancellation = useOperationCancellation(api, operations, actions);
  return <AppsScreen api={api} overview={overview} operations={operations} actions={actions} cancellation={cancellation} refresh={async () => { await api.refresh(); }} />;
}

function completedOperation(
  app: SuiteAppId,
  kind: OperationSnapshot["kind"],
): OperationSnapshot {
  return buildOperation({
    id: `done-${app}`,
    app,
    kind,
    status: "done",
    progress: { transferred: 1, total: 1, percent: 100, bytesPerSecond: null },
    startedAt: new Date(0).toISOString(),
    finishedAt: new Date(1).toISOString(),
  });
}

describe("AppsScreen", () => {
  it("communicates app availability through the primary actions without status badges", async () => {
    render(<Harness api={createMockApi()} />);
    const grid = await screen.findByRole("group", { name: "Apps" });
    const card = (name: string) => within(within(grid).getByRole("group", { name }));

    await waitFor(() => {
      expect(card("LumaCast").getByRole("button", { name: "Update" })).toBeEnabled();
      expect(card("Lumaflux").getByRole("button", { name: "Install" })).toBeEnabled();
      expect(card("LumaCloud").getByRole("button", { name: "Check for Updates" })).toBeEnabled();
    });
    for (const name of ["LumaChord", "LumaStream", "LumaSoundboard"]) {
      expect(card(name).getByRole("button", { name: "Not available" })).toBeDisabled();
    }

    expect(within(grid).queryByText(/^(?:Not installed|Installed |Update available)/)).not.toBeInTheDocument();
  });

  it("fills the icon slot with a placeholder when custom artwork fails to load", async () => {
    render(<Harness api={createMockApi()} />);

    const heading = await screen.findByRole("heading", { name: "Lumaflux" });
    const icon = within(heading).getByAltText("");
    fireEvent.error(icon);

    expect(icon).not.toBeInTheDocument();
    expect(heading.querySelector('[data-app-icon="placeholder"]')).toBeVisible();
    expect(heading).toHaveAccessibleName("Lumaflux");
  });

  it("opens the permission dialog when an ungranted app's Install is clicked", async () => {
    const api = createMockApi();
    render(<Harness api={api} />);

    await screen.findByText("Lumaflux");
    fireEvent.click(screen.getByRole("button", { name: "Install" }));

    expect(
      await screen.findByText("Allow LumaCloud to manage Lumaflux?"),
    ).toBeInTheDocument();
    expect(screen.getByText("app.lumaflux.desktop")).toBeInTheDocument();
  });

  it("Allow grants the app and then runs the original install", async () => {
    const api = createMockApi();
    const grantSpy = vi.spyOn(api, "grant");
    const installSpy = vi.spyOn(api, "install");

    render(<Harness api={api} />);

    await screen.findByText("Lumaflux");
    fireEvent.click(screen.getByRole("button", { name: "Install" }));
    await screen.findByText("Allow LumaCloud to manage Lumaflux?");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Allow" }));
      // Flush the microtask queue: `onAllow` awaits `api.grant(app)` before it
      // runs the original install action.
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(grantSpy).toHaveBeenCalledWith("flux");
    expect(installSpy).toHaveBeenCalledWith("flux", undefined);
    expect(grantSpy.mock.invocationCallOrder[0]).toBeLessThan(
      installSpy.mock.invocationCallOrder[0],
    );

    await waitFor(() =>
      expect(
        screen.queryByText("Allow LumaCloud to manage Lumaflux?"),
      ).not.toBeInTheDocument(),
    );

    // The mock advances a queued/downloading install on a real timer; cancel
    // it so nothing keeps ticking after the test (and the suite) ends.
    const operation = await installSpy.mock.results[0]!.value;
    await api.cancel(operation.id);
  });

  it("selects cards without starting operations and supports range and keyboard selection", async () => {
    const api = createMockApi();
    const installSpy = vi.spyOn(api, "install");
    const uninstallSpy = vi.spyOn(api, "uninstall");
    render(<Harness api={api} />);

    const cast = await screen.findByText("LumaCast");
    fireEvent.click(cast);
    expect(screen.getByText("1 selected")).toBeInTheDocument();
    expect(installSpy).not.toHaveBeenCalled();
    expect(uninstallSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("Lumaflux"), { shiftKey: true });
    expect(screen.getByText("2 selected")).toBeInTheDocument();

    fireEvent.keyDown(cast, { key: "a", ctrlKey: true });
    expect(screen.getByText("6 selected")).toBeInTheDocument();
    fireEvent.keyDown(cast, { key: "Escape" });
    expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
    expect(installSpy).not.toHaveBeenCalled();
    expect(uninstallSpy).not.toHaveBeenCalled();
  });

  it("does not run the primary install action on a modifier click", async () => {
    const api = createMockApi();
    const installSpy = vi.spyOn(api, "install");
    render(<Harness api={api} />);

    await screen.findByText("Lumaflux");
    fireEvent.click(screen.getByRole("button", { name: "Install" }), {
      ctrlKey: true,
    });

    expect(installSpy).not.toHaveBeenCalled();
    expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
  });

  it("keeps busy apps selected but excludes them from bulk actions", async () => {
    const api = createMockApi();
    const overview = await api.overview();
    const installSpy = vi.spyOn(api, "install");
    const busyOperation: OperationSnapshot = {
      ...completedOperation("cast", "update"),
      id: "busy-cast",
      status: "downloading",
      finishedAt: null,
      progress: { transferred: 5, total: 10, percent: 50, bytesPerSecond: 1 },
    };
    render(
      <StaticApps
        overview={overview}
        operations={[busyOperation]}
        api={api}
      />,
    );

    fireEvent.click(screen.getByText("LumaCast"));
    fireEvent.click(screen.getByText("Lumaflux"), { ctrlKey: true });

    expect(screen.getByText("2 selected")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Install or Update (1)" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Uninstall (1)" }),
    ).not.toBeInTheDocument();
    expect(installSpy).not.toHaveBeenCalled();
  });

  it("reviews grants once before installing or updating selected apps", async () => {
    const api = createMockApi();
    const grantSpy = vi.spyOn(api, "grant");
    const installSpy = vi
      .spyOn(api, "install")
      .mockImplementation(async (app) =>
        completedOperation(app, app === "flux" ? "install" : "update"),
      );
    render(<Harness api={api} />);

    fireEvent.click(await screen.findByText("LumaCast"));
    fireEvent.click(screen.getByText("Lumaflux"), { ctrlKey: true });
    fireEvent.click(
      screen.getByRole("button", { name: "Install or Update (2)" }),
    );

    const review = await screen.findByRole("dialog");
    expect(within(review).getByText("LumaCast")).toBeInTheDocument();
    expect(within(review).getByText("Lumaflux")).toBeInTheDocument();
    expect(within(review).getAllByText("Permission required")).toHaveLength(2);
    expect(installSpy).not.toHaveBeenCalled();
    expect(grantSpy).not.toHaveBeenCalled();

    fireEvent.click(
      within(review).getByRole("button", { name: "Allow and Continue" }),
    );

    await waitFor(() => expect(installSpy).toHaveBeenCalledTimes(2));
    expect(grantSpy).toHaveBeenNthCalledWith(1, "cast");
    expect(grantSpy).toHaveBeenNthCalledWith(2, "flux");
    expect(grantSpy.mock.invocationCallOrder[0]).toBeLessThan(
      installSpy.mock.invocationCallOrder[0],
    );
    expect(grantSpy.mock.invocationCallOrder[1]).toBeLessThan(
      installSpy.mock.invocationCallOrder[1],
    );
    expect(screen.queryByText("2 selected")).not.toBeInTheDocument();
  }, 10000);

  it("opens one uninstall review for Delete, excludes Cloud, and preserves user data by default", async () => {
    const api = createMockApi();
    const grantSpy = vi.spyOn(api, "grant");
    const uninstallSpy = vi
      .spyOn(api, "uninstall")
      .mockImplementation(async (app) => completedOperation(app, "uninstall"));
    render(<Harness api={api} />);

    const cast = await screen.findByText("LumaCast");
    fireEvent.keyDown(cast, { key: "Delete" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(cast);
    fireEvent.click(screen.getByRole("button", { name: "Select LumaCloud" }));
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    fireEvent.keyDown(cast, { key: "Delete" });

    const review = await screen.findByRole("dialog");
    expect(within(review).getByText("LumaCast")).toBeInTheDocument();
    expect(within(review).queryByText("LumaCloud")).not.toBeInTheDocument();
    expect(
      within(review).getByRole("checkbox", {
        name: "Also delete user data from these apps",
      }),
    ).not.toBeChecked();
    expect(grantSpy).not.toHaveBeenCalled();
    expect(uninstallSpy).not.toHaveBeenCalled();

    fireEvent.click(
      within(review).getByRole("button", { name: "Allow and Remove" }),
    );

    await waitFor(() => expect(uninstallSpy).toHaveBeenCalledOnce());
    expect(grantSpy).toHaveBeenCalledWith("cast");
    expect(uninstallSpy).toHaveBeenCalledWith("cast", {
      removeUserData: false,
    });
  });

  it("stops after the first bulk failure and keeps failed and pending apps selected", async () => {
    const api = createMockApi();
    await api.grant("cast");
    await api.grant("flux");
    const listeners = new Set<(operation: OperationSnapshot) => void>();
    let currentOperation: OperationSnapshot | null = null;
    vi.spyOn(api, "operations").mockImplementation(async () =>
      currentOperation ? [currentOperation] : [],
    );
    vi.spyOn(api, "onOperation").mockImplementation((callback) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    });
    const installSpy = vi
      .spyOn(api, "install")
      .mockImplementation(async (app) => {
        const queued: OperationSnapshot = {
          ...completedOperation(app, app === "cast" ? "update" : "install"),
          id: `queued-${app}`,
          status: "queued",
          error: null,
          finishedAt: null,
        };
        currentOperation = queued;
        setTimeout(() => {
          const failed: OperationSnapshot = {
            ...queued,
            status: "failed",
            error: "disk full",
            finishedAt: new Date().toISOString(),
          };
          currentOperation = failed;
          listeners.forEach((listener) => listener(failed));
        }, 0);
        return queued;
      });
    render(<Harness api={api} />);

    fireEvent.click(await screen.findByText("LumaCast"));
    fireEvent.click(screen.getByText("Lumaflux"), { ctrlKey: true });
    fireEvent.click(
      screen.getByRole("button", { name: "Install or Update (2)" }),
    );

    expect(
      await screen.findByText("Stopped at LumaCast. disk full"),
    ).toBeInTheDocument();
    expect(installSpy).toHaveBeenCalledOnce();
    expect(installSpy).toHaveBeenCalledWith("cast");
    expect(installSpy).not.toHaveBeenCalledWith("flux");
    expect(screen.getByText("2 selected")).toBeInTheDocument();
  });

  it("drops a completed app from selection when a later bulk action fails", async () => {
    const api = createMockApi();
    await api.grant("cast");
    await api.grant("flux");
    const installSpy = vi
      .spyOn(api, "install")
      .mockImplementation(async (app) => {
        if (app === "cast") return completedOperation(app, "update");
        throw new Error("release unavailable");
      });
    render(<Harness api={api} />);

    fireEvent.click(await screen.findByText("LumaCast"));
    fireEvent.click(screen.getByText("Lumaflux"), { ctrlKey: true });
    fireEvent.click(
      screen.getByRole("button", { name: "Install or Update (2)" }),
    );

    expect(
      await screen.findByText("Stopped at Lumaflux. release unavailable"),
    ).toBeInTheDocument();
    expect(installSpy).toHaveBeenCalledTimes(2);
    expect(installSpy).toHaveBeenNthCalledWith(1, "cast");
    expect(installSpy).toHaveBeenNthCalledWith(2, "flux");
    expect(screen.getByText("1 selected")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Select LumaCast" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByRole("button", { name: "Deselect Lumaflux" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("shows a check only on selected cards (an empty ring otherwise) and a solid Install vs an outlined inert button", async () => {
    const api = createMockApi();
    render(<Harness api={api} />);
    await screen.findByText("LumaCast");

    const unselected = screen.getByRole("button", { name: "Select LumaCast" });
    expect(unselected).toHaveAttribute("aria-pressed", "false");
    expect(unselected.querySelector("svg.lucide-check")).toBeNull();
    expect(unselected.querySelector("svg.lucide-circle")).not.toBeNull();

    fireEvent.click(unselected);
    const selected = await screen.findByRole("button", { name: "Deselect LumaCast" });
    expect(selected).toHaveAttribute("aria-pressed", "true");
    expect(selected.querySelector("svg.lucide-check")).not.toBeNull();
    expect(selected.querySelector("svg.lucide-circle")).toBeNull();

    // The call to action is solid; an inert button never shares its look.
    const update = screen.getByRole("button", { name: "Update" });
    expect(update.className).toContain("bg-brand-solid");
  });
});
