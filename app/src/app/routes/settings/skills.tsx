// Purpose: List Workspace Skills, install uploaded SKILL.md files and delete user Skills.
import { useQuery } from "@tanstack/react-query";
import { FolderOpen, Trash2, Upload } from "lucide-react";
import { useContext, useRef } from "react";
import { useOutletContext } from "react-router";
import { toast } from "sonner";

import type { AppRouteContext } from "@openchart/app/app/route-context";
import { Badge } from "@openchart/app/components/ui/badge";
import { Button } from "@openchart/app/components/ui/button";
import { ConfirmationDialog } from "@openchart/app/components/ui/dialog";
import { Card, CardItem } from "@openchart/app/components/ui/settings/card";
import { useAgentContext } from "@openchart/app/lib/agent/provider";
import {
  WorkspaceFileNavigation,
  defaultWorkspaceQueryOptions,
} from "@openchart/app/lib/workspace/workspace";
import { SettingsPage } from "./settings-page";

// tRPC sends the HTTP-style status at data.code; the label stays server-owned.
function isConflict(error: unknown) {
  return (
    error instanceof Error &&
    "data" in error &&
    typeof error.data === "object" &&
    error.data !== null &&
    "code" in error.data &&
    error.data.code === "CONFLICT"
  );
}

/**
 * Skills come from the default Workspace's `skills/` folder. Uploads install a
 * SKILL.md as-is and ask before replacing one with the same name; built-in
 * Skills can be opened and edited but not deleted, since they return on restart.
 * @example <SkillsSettings />
 */
export default function SkillsSettings() {
  const { transport } = useOutletContext<AppRouteContext>();
  const { agent } = useAgentContext();
  const openFile = useContext(WorkspaceFileNavigation);
  const workspace = useQuery(defaultWorkspaceQueryOptions(transport));
  const input = useRef<HTMLInputElement>(null);
  const { installSkill, removeSkill } = agent;
  const skills = useQuery(agent.skills);

  const install = (text: string, replace: boolean) =>
    installSkill.mutate(
      { text, replace },
      {
        onSuccess: ({ skill, created }) =>
          toast.success(`${created ? "Installed" : "Updated"} /${skill.name}`),
        onError: (error) =>
          isConflict(error)
            ? toast.error("Skill already exists", {
                description: `${error.message} Replace it with the uploaded file?`,
                action: {
                  label: "Replace",
                  onClick: () => install(text, true),
                },
              })
            : toast.error("Couldn’t install skill", {
                description: error.message,
              }),
      },
    );

  return (
    <SettingsPage title="Skills">
      <Card
        title="Skills"
        header={
          <div className="mb-4 flex items-start justify-between gap-6">
            <p>
              Reusable instructions the agent follows. Run one as{" "}
              <code className="font-mono">/name</code> in chat, or just ask for
              the task and the agent picks the matching skill. Ask the agent to
              “create a skill” to make your own.
            </p>
            <input
              ref={input}
              type="file"
              accept=".md,text/markdown,text/plain"
              className="hidden"
              aria-label="Skill file"
              onChange={async (event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) install(await file.text(), false);
              }}
            />
            <Button
              size="sm"
              variant="outline"
              className="shrink-0"
              isLoading={installSkill.isPending}
              disabled={installSkill.isPending}
              onClick={() => input.current?.click()}
            >
              {installSkill.isPending ? null : <Upload aria-hidden />}
              Upload SKILL.md
            </Button>
          </div>
        }
      >
        {skills.isError ? (
          <p role="alert" className="text-muted-foreground">
            Skills couldn’t be loaded.{" "}
            <Button
              size="xs"
              variant="outline"
              onClick={() => skills.refetch()}
            >
              Retry
            </Button>
          </p>
        ) : skills.isPending ? (
          <p role="status" className="text-muted-foreground">
            Loading skills…
          </p>
        ) : skills.data?.length === 0 ? (
          <p className="text-muted-foreground">No skills yet.</p>
        ) : (
          <ul aria-label="Skills">
            {skills.data?.map((skill) => (
              <CardItem
                key={skill.name}
                as="li"
                align="start"
                title={
                  <span className="flex items-center gap-2">
                    <span className="font-mono">/{skill.name}</span>
                    {skill.shipped ? (
                      <Badge variant="outline">Built-in</Badge>
                    ) : null}
                  </span>
                }
                description={
                  <>
                    {skill.description}
                    {skill.argumentHint ? (
                      <span className="mt-1 block font-mono text-xs">
                        /{skill.name} {skill.argumentHint}
                      </span>
                    ) : null}
                  </>
                }
                actions={
                  <div className="flex gap-1">
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Open ${skill.name} in Workspace`}
                      title="Open in Workspace"
                      disabled={!openFile || !workspace.data}
                      onClick={() =>
                        workspace.data &&
                        openFile?.({
                          workspaceId: workspace.data,
                          path: skill.path,
                        })
                      }
                    >
                      <FolderOpen aria-hidden />
                    </Button>
                    {skill.shipped ? null : (
                      <ConfirmationDialog
                        title={`Delete /${skill.name}?`}
                        body={`This deletes the ${skill.path.replace(/\/SKILL\.md$/, "")} folder and every file in it.`}
                        pending={removeSkill.isPending}
                        isDone={removeSkill.isSuccess}
                        triggerButton={
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`Delete ${skill.name}`}
                            title="Delete"
                          >
                            <Trash2 aria-hidden />
                          </Button>
                        }
                        confirmButton={
                          <Button
                            variant="destructive"
                            isLoading={removeSkill.isPending}
                            disabled={removeSkill.isPending}
                            onClick={() =>
                              removeSkill.mutate({ name: skill.name })
                            }
                          >
                            Delete
                          </Button>
                        }
                      />
                    )}
                  </div>
                }
              />
            ))}
          </ul>
        )}
      </Card>
    </SettingsPage>
  );
}
