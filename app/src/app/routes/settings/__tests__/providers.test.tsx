import { renderWithToaster as render } from "@openchart/app/testing/test-utils";
import { createQueryClient } from "@openchart/app/lib/react-query/react-query";
// Purpose: Verify the registered provider's controls and honest access, loading and error states.
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import ProviderSettings from "@openchart/app/app/routes/settings/providers";

const rpc = vi.hoisted(() => ({
  providers: { checkAccess: { query: vi.fn() }, refresh: { mutate: vi.fn() } },
  access: {
    auth: { getState: { query: vi.fn() } },
  },
}));
const updateConfig = vi.hoisted(() => vi.fn());
const refreshConfig = vi.hoisted(() => vi.fn());
const preference = vi.hoisted(() => ({
  ccxt: true,
  isSaving: false,
  configAvailable: true,
  readError: null as Error | null,
}));
const navigate = vi.hoisted(() => vi.fn());
const clerk = vi.hoisted(() => ({ openSignIn: vi.fn() }));
const listeners = new Set<(frame: unknown) => void>();
const transport = {
  rpc,
  events: {
    subscribe: ({ next }: { next: (frame: unknown) => void }) => {
      listeners.add(next);
      return { unsubscribe: () => listeners.delete(next) };
    },
  },
};
vi.mock("@clerk/react", () => ({ useClerk: () => clerk }));
vi.mock("react-router", () => ({
  useOutletContext: () => ({ transport }),
  useNavigate: () => navigate,
}));
vi.mock("@openchart/app/hooks/use-config", () => ({
  useConfig: () => ({
    config: preference.configAvailable
      ? {
          providers: { ccxt: { enabled: preference.ccxt } },
        }
      : undefined,
    update: updateConfig,
    refresh: refreshConfig,
    readError: preference.readError,
    isSaving: preference.isSaving,
  }),
}));
vi.mock("@openchart/app/app/section-page", () => ({
  SectionPage: ({ children }: { children: ReactNode }) => (
    <main>{children}</main>
  ),
}));
let client: QueryClient;
beforeEach(() => {
  vi.spyOn(window, "open").mockReturnValue(null);
  preference.ccxt = true;
  preference.isSaving = false;
  preference.configAvailable = true;
  preference.readError = null;
  updateConfig.mockImplementation((_patch, options) => options?.onSuccess());
  rpc.access.auth.getState.query.mockResolvedValue({ status: "signed-out" });
  rpc.providers.checkAccess.query.mockResolvedValue({ status: "granted" });
  rpc.providers.refresh.mutate.mockResolvedValue(undefined);
  client = createQueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  client.clear();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
function show() {
  return render(
    <QueryClientProvider client={client}>
      <ProviderSettings />
    </QueryClientProvider>,
  );
}

const name = "Crypto exchanges (CCXT)";

test("the CCXT switch saves its preference", async () => {
  show();
  const toggle = await screen.findByRole("switch", { name: `Enable ${name}` });
  expect(toggle).toBeChecked();
  fireEvent.click(toggle);
  expect(updateConfig).toHaveBeenCalledWith({
    providers: { ccxt: { enabled: false } },
  });
});

test("retired providers and the TradingView account are absent", async () => {
  show();
  await screen.findByRole("switch", { name: `Enable ${name}` });
  for (const retired of [
    "Binance",
    "Yahoo Finance",
    "TradingView",
    "OpenChart Cloud",
  ])
    expect(screen.queryByText(retired)).not.toBeInTheDocument();
  expect(rpc.providers.checkAccess.query).toHaveBeenCalledTimes(1);
  expect(rpc.providers.checkAccess.query).toHaveBeenCalledWith(
    { providerId: "ccxt" },
    expect.anything(),
  );
});

test.each([
  ["subscribe", "Subscribe"],
  ["manage-subscription", "Manage subscription"],
])("access requirement %s replaces the switch", async (action) => {
  rpc.providers.checkAccess.query.mockResolvedValue({
    status: "required",
    action,
  });
  show();
  expect(
    await screen.findByText(`Access to ${name} is unavailable.`),
  ).toBeVisible();
  expect(navigate).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("switch", { name: `Enable ${name}` }),
  ).not.toBeInTheDocument();
  expect(updateConfig).not.toHaveBeenCalled();
});

test("sign-in opens Clerk's modal, and signing in rechecks access", async () => {
  rpc.providers.checkAccess.query.mockResolvedValue({
    status: "required",
    action: "sign-in",
  });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
  expect(clerk.openSignIn).toHaveBeenCalledOnce();
  rpc.access.auth.getState.query.mockResolvedValue({
    status: "signed-in",
    user: { id: "user_1" },
  });
  rpc.providers.checkAccess.query.mockResolvedValue({ status: "granted" });
  act(() => {
    for (const next of listeners)
      next({ kind: "event", event: { type: "integration.updated" } });
  });
  expect(
    await screen.findByRole("switch", { name: `Enable ${name}` }),
  ).toBeChecked();
  expect(updateConfig).not.toHaveBeenCalled();
});

test("access failures offer retry", async () => {
  rpc.providers.checkAccess.query.mockRejectedValue(
    new Error("Cannot check access"),
  );
  show();
  const retry = await screen.findByRole("button", {
    name: `Retry ${name} access`,
  });
  rpc.providers.checkAccess.query.mockResolvedValue({ status: "granted" });
  fireEvent.click(retry);
  expect(
    await screen.findByRole("switch", { name: `Enable ${name}` }),
  ).toBeChecked();
  expect(rpc.providers.refresh.mutate).toHaveBeenCalledOnce();
});

test("recovering access preserves a disabled provider preference", async () => {
  preference.ccxt = false;
  rpc.providers.checkAccess.query.mockResolvedValue({
    status: "required",
    action: "subscribe",
  });
  show();
  await screen.findByText(`Access to ${name} is unavailable.`);
  rpc.providers.checkAccess.query.mockResolvedValue({ status: "granted" });
  await act(() => client.invalidateQueries({ queryKey: ["provider-access"] }));
  expect(
    await screen.findByRole("switch", { name: `Enable ${name}` }),
  ).not.toBeChecked();
  expect(updateConfig).not.toHaveBeenCalled();
});

test("failed Config reads retain the logo credit and settings retry", async () => {
  preference.configAvailable = false;
  preference.readError = new Error("Settings unavailable");
  show();
  expect(screen.getByRole("link", { name: "Elbstream" })).toHaveAttribute(
    "href",
    "https://elbstream.com",
  );
  expect(
    screen.queryByRole("switch", { name: `Enable ${name}` }),
  ).not.toBeInTheDocument();
  fireEvent.click(
    within(screen.getByRole("alert")).getByRole("button", { name: "Retry" }),
  );
  expect(refreshConfig).toHaveBeenCalledOnce();
  expect(updateConfig).not.toHaveBeenCalled();
});
