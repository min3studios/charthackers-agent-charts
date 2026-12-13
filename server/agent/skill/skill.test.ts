// Purpose: Skills are Workspace files: parsed leniently, seeded create-only, and exposed as slash commands.
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { router } from "@openchart/server";
import { makeRuntime } from "@openchart/server/runtime";
import { temporaryHome } from "@openchart/server/home.test-utils";
import { skillIndex } from "@openchart/server/agent/tool/tools/skill";
import { userModelParts } from "@openchart/server/agent/session/message/model-message-user-parts";
import * as Tool from "@openchart/server/agent/tool/tool";
import { SaveSkillTool } from "@openchart/server/agent/tool/tools/save-skill";
import { Effect } from "effect";
import {
  Skills,
  ensureDefaultSkills,
  formatSkill,
  parseSkill,
  type SkillDraft,
} from "./skill";

const runtimes: ReturnType<typeof makeRuntime>[] = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.dispose()));
});

const skillFile = (name: string, body = "Steps") =>
  `---\nname: ${name}\ndescription: "Builds ${name}"\nargument-hint: <symbol>\nlicense: MIT\n---\n\n${body}\n`;

test("parses front matter leniently and rejects unusable files with a reason", () => {
  expect(parseSkill(skillFile("bubble-trades"))).toEqual({
    ok: true,
    skill: {
      name: "bubble-trades",
      description: "Builds bubble-trades",
      argumentHint: "<symbol>",
      instructions: "Steps",
    },
  });
  expect(
    parseSkill("﻿---\r\nname: a\r\ndescription: d\r\n---\r\nBody"),
  ).toMatchObject({ ok: true, skill: { name: "a", instructions: "Body" } });
  expect(parseSkill("no header")).toEqual({
    ok: false,
    reason: "missing --- front matter",
  });
  expect(parseSkill("---\nname: Bad Name\ndescription: d\n---\nx")).toEqual({
    ok: false,
    reason: 'invalid name "Bad Name"',
  });
  expect(parseSkill("---\nname: a\n---\nx")).toEqual({
    ok: false,
    reason: "missing description",
  });
  expect(parseSkill("---\nname: a\ndescription: d\n---\n  ")).toEqual({
    ok: false,
    reason: "empty instructions",
  });
});

test("seeds shipped skills create-only and serves Workspace skills as slash commands", async () => {
  const home = temporaryHome();
  const directory = path.join(home, "workspaces/default/skills");
  await mkdir(path.join(directory, "create-skill"), { recursive: true });
  await writeFile(
    path.join(directory, "create-skill/SKILL.md"),
    skillFile("create-skill", "Edited"),
  );
  for (const [folder, text] of [
    ["bubble-trades", skillFile("bubble-trades", "Plot big trades")],
    ["mismatch", skillFile("other-name")],
    ["broken", "no header"],
    ["best-of-n", skillFile("best-of-n")],
  ]) {
    await mkdir(path.join(directory, folder!), { recursive: true });
    await writeFile(path.join(directory, folder!, "SKILL.md"), text!);
  }
  const runtime = makeRuntime({
    home,
    models: { fetchEnabled: false, userAgent: "skill-test" },
  });
  runtimes.push(runtime);
  await runtime.context();
  const rpc = router.createCaller({ runtime });

  // Edits to a shipped skill survive startup; a deleted one comes back.
  expect(
    await readFile(path.join(directory, "create-skill/SKILL.md"), "utf8"),
  ).toContain("Edited");
  await rm(path.join(directory, "create-skill"), { recursive: true });
  await runtime.runPromise(ensureDefaultSkills());
  const shipped = (await readdir(new URL("./skills/", import.meta.url))).sort();
  for (const name of shipped)
    expect(
      await readFile(path.join(directory, name, "SKILL.md"), "utf8"),
    ).toContain(`name: ${name}`);

  // Invalid and mismatched files are skipped; built-in command names win.
  const skills = await runtime.runPromise(
    Skills.use((service) => service.list()),
  );
  expect(skills.map(({ name }) => name)).toEqual([
    "best-of-n",
    "bubble-trades",
    "create-skill",
  ]);
  const commands = await rpc.agent.commands();
  expect(commands.filter(({ name }) => name === "best-of-n")).toEqual([
    expect.objectContaining({ type: "workflow" }),
  ]);
  expect(commands).toContainEqual({
    name: "bubble-trades",
    type: "skill",
    description: "Builds bubble-trades",
    argumentHint: "<symbol>",
    hints: [],
  });

  // A skill command snapshots its instructions and restores for editing.
  const parts = await rpc.agent.buildCommand({
    command: "bubble-trades",
    arguments: " BTCUSDT 5m ",
  });
  expect(parts).toEqual([
    {
      type: "context",
      context: {
        kind: "skill",
        name: "bubble-trades",
        arguments: "BTCUSDT 5m",
        instructions: "Plot big trades",
      },
    },
  ]);
  expect(await rpc.agent.restoreCommand(parts[0]!)).toEqual({
    command: "bubble-trades",
    arguments: "BTCUSDT 5m",
  });
  await expect(
    rpc.agent.buildCommand({ command: "broken", arguments: "" }),
  ).rejects.toThrow();

  // The prompt index lists names and descriptions only.
  expect(skillIndex([])).toBeUndefined();
  expect(skillIndex(skills)).toContain("- bubble-trades: Builds bubble-trades");
  expect(skillIndex(skills)).not.toContain("Plot big trades");
});

test("frames an invoked skill's instructions and arguments for the model", () => {
  const part = (args: string) =>
    ({
      id: "prt_1",
      messageID: "msg_1",
      sessionID: "ses_1",
      type: "context",
      context: {
        kind: "skill",
        name: "bubble-trades",
        arguments: args,
        instructions: "Plot big trades",
      },
    }) as never;
  const [framed] = userModelParts([part("BTCUSDT")]);
  expect(framed).toEqual({
    type: "text",
    text: expect.stringContaining("Plot big trades"),
  });
  expect((framed as { text: string }).text).toContain(
    "Skill arguments from the user: BTCUSDT",
  );
  expect((userModelParts([part("")])[0] as { text: string }).text).toContain(
    "The user gave no arguments",
  );
});

test("save_skill asks first, validates, refuses silent overwrites and replaces on request", async () => {
  const home = temporaryHome();
  const runtime = makeRuntime({
    home,
    models: { fetchEnabled: false, userAgent: "skill-save-test" },
  });
  runtimes.push(runtime);
  await runtime.context();
  const asked: Tool.PermissionRequest[] = [];
  const context: Tool.Context = {
    rootRunID: "agr_test",
    sessionID: "session",
    messageID: "message",
    callID: "call",
    agent: "analyst",
    messages: [],
    metadata: () => Effect.die("save_skill must not report progress"),
    ask: (request) => Effect.sync(() => void asked.push(request)),
  };
  const save = (input: Record<string, unknown>) =>
    runtime.runPromise(
      Effect.gen(function* () {
        const tool = yield* Tool.init(yield* SaveSkillTool);
        const result = yield* tool.execute(input as never, context);
        return (result.output as { value: string }).value;
      }),
    );
  const file = path.join(
    home,
    "workspaces/default/skills/scalp-levels/SKILL.md",
  );
  const draft = {
    name: "scalp-levels",
    description: "Marks scalp levels.\nUse for intraday.",
    argumentHint: "<symbol>",
    instructions: "  Step one  ",
  };

  expect(await save(draft)).toBe(
    "Created skills/scalp-levels/SKILL.md. The user can run it as /scalp-levels <symbol>.",
  );
  expect(asked[0]).toMatchObject({
    permission: "save_skill",
    patterns: ["scalp-levels"],
  });
  const written = await readFile(file, "utf8");
  // Line breaks in front matter collapse so the file parses back identically.
  expect(parseSkill(written)).toEqual({
    ok: true,
    skill: {
      name: "scalp-levels",
      description: "Marks scalp levels. Use for intraday.",
      argumentHint: "<symbol>",
      instructions: "Step one",
    },
  });
  const reparsed = parseSkill(written) as { skill: SkillDraft };
  expect(formatSkill(reparsed.skill)).toBe(written);

  expect(await save({ ...draft, instructions: "Changed" })).toContain(
    "already exists",
  );
  expect(await readFile(file, "utf8")).toBe(written);
  expect(
    await save({ ...draft, instructions: "Changed", replace: true }),
  ).toMatch(/^Updated skills\/scalp-levels\/SKILL\.md/);
  expect(await readFile(file, "utf8")).toContain("Changed");
  expect(await save({ ...draft, name: "empty", instructions: " " })).toBe(
    "Not saved: empty instructions. Names are lowercase kebab-case; description and instructions are required.",
  );
  expect(
    await runtime.runPromise(Skills.use((skills) => skills.get("empty"))),
  ).toBeUndefined();

  // Rejected permission propagates and writes nothing.
  await expect(
    runtime.runPromise(
      Effect.gen(function* () {
        const tool = yield* Tool.init(yield* SaveSkillTool);
        return yield* tool.execute({ ...draft, name: "denied" } as never, {
          ...context,
          ask: () => Effect.die("Permission rejected"),
        });
      }),
    ),
  ).rejects.toThrow("Permission rejected");
  expect(
    await runtime.runPromise(Skills.use((skills) => skills.get("denied"))),
  ).toBeUndefined();
});

test("tRPC lists shipped flags, installs uploads byte for byte, and removes whole folders", async () => {
  const home = temporaryHome();
  const runtime = makeRuntime({
    home,
    models: { fetchEnabled: false, userAgent: "skill-rpc-test" },
  });
  runtimes.push(runtime);
  await runtime.context();
  const rpc = router.createCaller({ runtime });
  const upload = skillFile("bubble-trades", "Plot big trades");

  expect(
    await rpc.agent.installSkill({ text: upload, replace: false }),
  ).toEqual({
    created: true,
    skill: expect.objectContaining({ name: "bubble-trades", shipped: false }),
  });
  // Unknown front matter (license) survives an upload.
  const folder = path.join(home, "workspaces/default/skills/bubble-trades");
  expect(await readFile(path.join(folder, "SKILL.md"), "utf8")).toBe(upload);
  await expect(
    rpc.agent.installSkill({ text: upload, replace: false }),
  ).rejects.toMatchObject({
    code: "CONFLICT",
    message: "A skill named bubble-trades already exists.",
  });
  await expect(
    rpc.agent.installSkill({ text: "no header", replace: true }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });

  expect(
    (await rpc.agent.skills()).map(({ name, shipped }) => [name, shipped]),
  ).toEqual([
    ["bubble-trades", false],
    ["create-skill", true],
  ]);
  await writeFile(path.join(folder, "template.widget.tsx"), "export {}");
  await rpc.agent.removeSkill({ name: "bubble-trades" });
  await expect(readdir(folder)).rejects.toThrow();
  await rpc.agent.removeSkill({ name: "bubble-trades" });
  expect((await rpc.agent.commands()).map(({ name }) => name)).not.toContain(
    "bubble-trades",
  );
});
