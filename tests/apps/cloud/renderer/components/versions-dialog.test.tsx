import { cleanup, render, screen } from "@testing-library/react";
import { suiteApp } from "@lumacast/suite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VersionsDialog } from "../../../../../apps/cloud/renderer/components/versions-dialog";
import { createMockApi } from "../../../../../apps/cloud/renderer/mock-api";

afterEach(cleanup);

function openVersions(installedVersion: string | null, api = createMockApi()) {
  render(
    <VersionsDialog
      open
      descriptor={suiteApp("cast")}
      installedVersion={installedVersion}
      api={api}
      onClose={() => {}}
      onSelectVersion={() => {}}
    />,
  );
}

describe("VersionsDialog", () => {
  it("shows the installed version when its release is missing", async () => {
    openVersions("99.0.0");
    expect(await screen.findByText("Installed version 99.0.0")).toBeVisible();
  });

  it("shows an unknown installed version even when the catalog is empty", async () => {
    const api = createMockApi();
    vi.spyOn(api, "releases").mockResolvedValue([]);
    openVersions("", api);
    expect(await screen.findByText("No releases available")).toBeVisible();
    expect(screen.getByText("Installed version unknown")).toBeVisible();
  });

  it("uses the existing installed badge when the release is listed", async () => {
    openVersions("0.1.26");
    expect(await screen.findByText("Installed")).toBeVisible();
    expect(screen.queryByText(/^Installed version/)).not.toBeInTheDocument();
  });

  it("omits the installed detail for an uninstalled app", async () => {
    openVersions(null);
    expect(await screen.findByText("0.1.27")).toBeVisible();
    expect(screen.queryByText(/^Installed version/)).not.toBeInTheDocument();
  });
});
