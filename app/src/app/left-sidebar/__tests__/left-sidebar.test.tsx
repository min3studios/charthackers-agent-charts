// Purpose: Verify the sidebar's account row shows the community links until an update is downloaded, then its restart button instead.
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expect, test, vi } from "vitest";

import { communityUrls } from "@openchart/app/app/community-urls";
import { LeftSidebar } from "@openchart/app/app/left-sidebar";
import { SidebarProvider } from "@openchart/app/components/ui/sidebar";
import type { AppTransport } from "@openchart/app/lib/transport/transport";
import { AppHostProvider } from "@openchart/app/lib/host/host";
import { testAppHost } from "@openchart/app/testing/test-utils";

// Account entry points are off in this build; the account row is tested both ways.
const accounts = vi.hoisted(() => ({ enabled: true }));
vi.mock("@openchart/app/features/account/accounts-enabled", () => ({
  get ACCOUNTS_ENABLED() {
    return accounts.enabled;
  },
}));
vi.mock("@clerk/react", () => ({
  UserAvatar: () => <span />,
  useClerk: () => ({ openSignIn: vi.fn() }),
  useUser: () => ({ user: { fullName: "Xiaowen Zhang" } }),
}));
// The sections above the footer have their own tests.
vi.mock("@openchart/app/app/left-sidebar/nav-main", () => ({
  NavMain: () => null,
}));
vi.mock("@openchart/app/app/left-sidebar/nav-dashboards", () => ({
  NavDashboards: () => null,
}));
vi.mock("@openchart/app/app/left-sidebar/nav-alerts", () => ({
  NavAlerts: () => null,
}));
vi.mock("@openchart/app/app/left-sidebar/nav-chats", () => ({
  NavChats: () => null,
}));
// Signed out: no Cloud offer above the account row.
vi.mock("@openchart/app/features/account/use-account", () => ({
  useAccount: () => ({ data: { status: "signed-out" } }),
}));
vi.mock("@openchart/app/app/routes/settings/provider-access", () => ({
  useRefreshProviderAccess: () => ({ mutate: vi.fn() }),
}));

function mountSidebar() {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  let announce: (release: string) => void = () => {};
  const host = testAppHost({
    onUpdateReady: (listener) => {
      announce = listener;
      return () => {};
    },
  });
  render(
    <MemoryRouter>
      <AppHostProvider value={host}>
        <SidebarProvider>
          <LeftSidebar
            transport={{} as AppTransport}
            chats={{} as never}
            onCreateChat={() => {}}
            dashboards={{} as never}
            onCreateDashboard={() => {}}
          />
        </SidebarProvider>
      </AppHostProvider>
    </MemoryRouter>,
  );
  return (release: string) => announce(release);
}

test("with accounts disabled the row shows only the community links, never Sign in or Profile", () => {
  accounts.enabled = false;
  try {
    mountSidebar();
    expect(screen.getByRole("link", { name: "ChartHackers" })).toBeVisible();
    expect(
      screen.queryByRole("link", { name: "Xiaowen Zhang" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Sign in")).not.toBeInTheDocument();
  } finally {
    accounts.enabled = true;
    vi.unstubAllGlobals();
  }
});

test("a downloaded update replaces the ChartHackers and GitHub icons on the account row", () => {
  const announceUpdate = mountSidebar();
  const restart = { name: "Restart to install OpenChart 0.1.10" };
  expect(screen.getByRole("link", { name: "ChartHackers" })).toHaveAttribute(
    "href",
    communityUrls.chartHackers,
  );
  expect(
    screen.getByRole("link", { name: "Built on OpenChart" }),
  ).toHaveAttribute("href", communityUrls.github);
  expect(screen.queryByRole("button", restart)).not.toBeInTheDocument();
  act(() => announceUpdate("OpenChart 0.1.10"));
  expect(screen.getByRole("button", restart)).toBeInTheDocument();
  expect(
    screen.queryByRole("link", { name: "ChartHackers" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("link", { name: "Built on OpenChart" }),
  ).not.toBeInTheDocument();
  // The account link stays, now followed by the restart button alone.
  expect(screen.getByRole("link", { name: "Xiaowen Zhang" })).toHaveAttribute(
    "href",
    "/app/settings/profile",
  );
  vi.unstubAllGlobals();
});
