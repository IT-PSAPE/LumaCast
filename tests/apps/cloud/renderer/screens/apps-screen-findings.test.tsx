import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMockApi } from "../../../../../apps/cloud/renderer/mock-api";
import { useSuite } from "../../../../../apps/cloud/renderer/hooks/use-suite";
import { AppsScreen } from "../../../../../apps/cloud/renderer/screens/apps-screen";
import { UpdatesScreen } from "../../../../../apps/cloud/renderer/screens/updates-screen";
import { SettingsScreen } from "../../../../../apps/cloud/renderer/screens/settings-screen";
import { useManagedActionOwner } from "../../../../../apps/cloud/renderer/hooks/use-cloud-actions";
import type { CloudDesktopAPI } from "../../../../../apps/cloud/shared/desktop-api";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Harness({ api, online = true, screen: which = "apps" }: { api: CloudDesktopAPI; online?: boolean; screen?: "apps" | "updates" }) {
  const { overview, operations, refresh, store } = useSuite(api);
  const actions = useManagedActionOwner(store, operations);
  if (!overview) return null;
  return which === "apps" ? (
    <AppsScreen overview={overview} operations={operations} api={api} refresh={refresh} actions={actions} online={online} />
  ) : (
    <UpdatesScreen overview={overview} api={api} actions={actions} online={online} />
  );
}

describe("Cloud rendered findings", () => {
  it("names each card's More actions button after its app", async () => {
    render(<Harness api={createMockApi()} />);
    await screen.findByText("LumaCast");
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
    expect(launch.closest("label")?.className).toContain("label-sm");
    expect(screen.queryByRole("heading", { name: "Check for updates on launch" })).toBeNull();
  });
});
