// Purpose: Skills settings lists, uploads with a replace prompt, opens and deletes only user Skills.
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { renderWithToaster as render } from "@openchart/app/testing/test-utils";
import { WorkspaceFileNavigation } from "@openchart/app/lib/workspace/workspace";
import SkillsSettings from "@openchart/app/app/routes/settings/skills";

const agent = vi.hoisted(() => ({
  skills: {
    queryKey: ["skills"],
    queryFn: vi.fn(async (): Promise<unknown[]> => []),
  },
  installSkill: { mutate: vi.fn(), isPending: false },
  removeSkill: { mutate: vi.fn(), isPending: false, isSuccess: false },
}));
vi.mock("react-router", () => ({
  useOutletContext: () => ({ transport: { url: "test" } }),
}));
vi.mock("@openchart/app/lib/agent/provider", () => ({
  useAgentContext: () => ({ agent }),
}));
vi.mock("@openchart/app/app/routes/settings/settings-page", () => ({
  SettingsPage: ({ children }: { children: ReactNode }) => (
    <main>{children}</main>
  ),
}));
vi.mock("@openchart/app/lib/workspace/workspace", async (original) => ({
  ...(await original<object>()),
  defaultWorkspaceQueryOptions: () => ({
    queryKey: ["default-workspace"],
    queryFn: async () => "wks_default",
  }),
}));

const skill = (name: string, shipped: boolean) => ({
  name,
  description: `Does ${name}`,
  path: `skills/${name}/SKILL.md`,
  instructions: "Steps",
  shipped,
  ...(shipped ? {} : { argumentHint: "<symbol>" }),
});

beforeEach(() => {
  // Electron's File reads text directly; jsdom's needs FileReader.
  if (!("text" in File.prototype))
    Object.defineProperty(File.prototype, "text", {
      configurable: true,
      value(this: File) {
        return new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.readAsText(this);
        });
      },
    });
  agent.skills.queryFn.mockReset();
  agent.skills.queryFn.mockResolvedValue([
    skill("create-skill", true),
    skill("bubble-trades", false),
  ]);
  agent.installSkill.mutate.mockReset();
  agent.removeSkill.mutate.mockReset();
});

function mount() {
  const openFile = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <WorkspaceFileNavigation.Provider value={openFile}>
        <SkillsSettings />
      </WorkspaceFileNavigation.Provider>
    </QueryClientProvider>,
  );
  return { openFile, view };
}

test("lists skills, opens files, and deletes only user skills after confirmation", async () => {
  const user = userEvent.setup();
  const { openFile } = mount();
  const rows = within(
    await screen.findByRole("list", { name: "Skills" }),
  ).getAllByRole("listitem");
  expect(rows[0]).toHaveTextContent("/create-skillBuilt-in");
  expect(rows[1]).toHaveTextContent("/bubble-trades <symbol>");
  expect(
    screen.queryByRole("button", { name: "Delete create-skill" }),
  ).not.toBeInTheDocument();

  const open = screen.getByRole("button", {
    name: "Open bubble-trades in Workspace",
  });
  await waitFor(() => expect(open).toBeEnabled());
  await user.click(open);
  expect(openFile).toHaveBeenCalledWith({
    workspaceId: "wks_default",
    path: "skills/bubble-trades/SKILL.md",
  });

  await user.click(
    screen.getByRole("button", { name: "Delete bubble-trades" }),
  );
  expect(agent.removeSkill.mutate).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Delete" }));
  expect(agent.removeSkill.mutate).toHaveBeenCalledWith({
    name: "bubble-trades",
  });
});

test("uploads a SKILL.md and offers Replace when the name is taken", async () => {
  const user = userEvent.setup();
  mount();
  const conflict = Object.assign(
    new Error("A skill named demo already exists."),
    {
      data: { code: "CONFLICT" },
    },
  );
  agent.installSkill.mutate.mockImplementationOnce((_input, options) =>
    options.onError(conflict),
  );
  agent.installSkill.mutate.mockImplementationOnce((_input, options) =>
    options.onSuccess({ skill: { name: "demo" }, created: false }),
  );
  const text = "---\nname: demo\ndescription: d\n---\nSteps";
  await user.upload(
    screen.getByLabelText("Skill file"),
    new File([text], "SKILL.md", { type: "text/markdown" }),
  );
  await waitFor(() =>
    expect(agent.installSkill.mutate).toHaveBeenLastCalledWith(
      { text, replace: false },
      expect.anything(),
    ),
  );
  await user.click(await screen.findByRole("button", { name: "Replace" }));
  expect(agent.installSkill.mutate).toHaveBeenLastCalledWith(
    { text, replace: true },
    expect.anything(),
  );
  expect(await screen.findByText("Updated /demo")).toBeInTheDocument();
});

test("shows an empty state, and a retry after a failed read", async () => {
  const user = userEvent.setup();
  agent.skills.queryFn.mockResolvedValueOnce([]);
  const empty = mount();
  expect(await screen.findByText("No skills yet.")).toBeInTheDocument();
  empty.view.unmount();
  agent.skills.queryFn.mockRejectedValueOnce(new Error("offline"));
  mount();
  await user.click(await screen.findByRole("button", { name: "Retry" }));
  expect(
    await screen.findByRole("list", { name: "Skills" }),
  ).toBeInTheDocument();
});
