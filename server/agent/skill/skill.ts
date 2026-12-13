// Purpose: Loads authored Skills from the default Workspace and seeds the shipped ones.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Context, Effect, FileSystem, Layer, Schema } from "effect";
import { Transactor } from "@openchart/server/lib/resource";
import { workspaceResource } from "@openchart/server/resources/workspace";
import { Workspaces } from "@openchart/server/workspace/workspace";
import { DirectoryPath, RelPath } from "@openchart/server/workspace/contract";
import { SkillExists, SkillInvalid, SkillWriteFailed } from "./errors";

/** Folder of the default Workspace that holds one `<name>/SKILL.md` per Skill. */
export const SKILLS_DIRECTORY = "skills";

/** Skill and slash-command name: lowercase kebab-case, like `create-heatmap`. */
export const SkillName = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,63}$/, {
    message: "Skill names use lowercase letters, digits and hyphens",
  }),
);

/**
 * One parsed Skill: reusable instructions the Agent follows for a kind of task.
 * `path` is Workspace-relative; `instructions` is the Markdown body.
 */
export interface Skill {
  readonly name: string;
  readonly description: string;
  readonly argumentHint?: string;
  readonly path: string;
  readonly instructions: string;
}

/** Why a SKILL.md was rejected; parsing never throws. */
export type SkillParseResult =
  | { readonly ok: true; readonly skill: Omit<Skill, "path"> }
  | { readonly ok: false; readonly reason: string };

/**
 * Parses a SKILL.md: a `---` front matter block with `name`, `description` and
 * optional `argument-hint` (`key: value` lines, values optionally quoted),
 * then a non-empty Markdown body. Other keys are ignored so files written for
 * other Agent Skills hosts still load.
 * @example parseSkill("---\nname: demo\ndescription: Demo\n---\nSteps");
 */
export function parseSkill(text: string): SkillParseResult {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(
    text,
  );
  if (!match) return { ok: false, reason: "missing --- front matter" };
  const fields = new Map<string, string>();
  for (const line of match[1]!.split(/\r?\n/)) {
    const field = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!field) continue;
    const raw = field[2]!.trim();
    const quoted = /^(["'])(.*)\1$/.exec(raw);
    fields.set(field[1]!.toLowerCase(), quoted ? quoted[2]! : raw);
  }
  const name = fields.get("name") ?? "";
  const description = fields.get("description") ?? "";
  const argumentHint = fields.get("argument-hint");
  const instructions = text.slice(match[0].length).trim();
  if (!Schema.is(SkillName)(name))
    return { ok: false, reason: `invalid name "${name}"` };
  if (!description) return { ok: false, reason: "missing description" };
  if (description.length > 1024)
    return { ok: false, reason: "description exceeds 1024 characters" };
  if (!instructions) return { ok: false, reason: "empty instructions" };
  return {
    ok: true,
    skill: {
      name,
      description,
      ...(argumentHint ? { argumentHint } : {}),
      instructions,
    },
  };
}

/** Fields of a Skill before it is written; `formatSkill` renders the file. */
export interface SkillDraft {
  readonly name: string;
  readonly description: string;
  readonly argumentHint?: string;
  readonly instructions: string;
}

/**
 * Renders a SKILL.md that `parseSkill` reads back to the same fields.
 * Front matter values are single lines, so line breaks become spaces.
 * @example formatSkill({ name: "demo", description: "Demo", instructions: "Steps" });
 */
export function formatSkill(draft: SkillDraft) {
  const line = (value: string) => value.replace(/\s*\r?\n\s*/g, " ").trim();
  return [
    "---",
    `name: ${line(draft.name)}`,
    `description: ${line(draft.description)}`,
    ...(draft.argumentHint?.trim()
      ? [`argument-hint: ${line(draft.argumentHint)}`]
      : []),
    "---",
    "",
    draft.instructions.trim(),
    "",
  ].join("\n");
}

/** Reads Skills on demand; disk is the only store, so edits apply immediately. */
export class Skills extends Context.Service<
  Skills,
  {
    /**
     * Lists valid Skills in name order. Each `skills/<name>/SKILL.md` must
     * declare the same `name` as its folder. Invalid or unreadable files are
     * logged and skipped, and an unavailable Workspace lists nothing, so a
     * broken Skill never blocks chat.
     * @example const skills = yield* (yield* Skills).list();
     */
    readonly list: () => Effect.Effect<readonly Skill[]>;
    /**
     * Reads one Skill by name, or undefined when it is absent or invalid.
     * @example const skill = yield* (yield* Skills).get("create-heatmap");
     */
    readonly get: (name: string) => Effect.Effect<Skill | undefined>;
    /**
     * Writes `skills/<name>/SKILL.md` after checking it parses back to the
     * same fields. An existing file is replaced only when `replace` is true,
     * using its current hash so a concurrent edit fails instead of being lost.
     * Fails with SkillInvalid, SkillExists or SkillWriteFailed; nothing is
     * written on failure.
     * @example yield* skills.save({ name, description, instructions }, false);
     */
    readonly save: (
      draft: SkillDraft,
      replace: boolean,
    ) => Effect.Effect<
      { readonly skill: Skill; readonly created: boolean },
      SkillInvalid | SkillExists | SkillWriteFailed
    >;
  }
>()("@openchart/server/Skills") {}

/**
 * Reads Skills from the default Workspace. Requires the Workspaces registry
 * and the database that registers the default Workspace.
 * @example const layer = SkillsLayer.pipe(Layer.provide(WorkspacesLayer));
 */
export const SkillsLayer = Layer.effect(
  Skills,
  Effect.gen(function* () {
    const workspaces = yield* Workspaces;
    const workspaceId = yield* Transactor.run(
      workspaceResource.transitions.getDefault(),
    );
    const read = Effect.fn("Skills.read")(function* (name: string) {
      if (!Schema.is(SkillName)(name)) return undefined;
      const workspace = yield* workspaces.open(workspaceId);
      const relative = yield* Schema.decodeUnknownEffect(RelPath)(
        `${SKILLS_DIRECTORY}/${name}/SKILL.md`,
      );
      const file = yield* workspace.read(relative);
      const parsed = parseSkill(
        Buffer.from(file.base64, "base64").toString("utf8"),
      );
      if (!parsed.ok) {
        yield* Effect.logWarning(
          `Skipping skill ${relative}: ${parsed.reason}`,
        );
        return undefined;
      }
      if (parsed.skill.name !== name) {
        yield* Effect.logWarning(
          `Skipping skill ${relative}: name "${parsed.skill.name}" differs from its folder`,
        );
        return undefined;
      }
      return { ...parsed.skill, path: relative } satisfies Skill;
    });
    const get = (name: string) =>
      read(name).pipe(
        Effect.catchTag("EntryMissing", () => Effect.succeed(undefined)),
        Effect.catch((error) =>
          Effect.logWarning(`Skill ${name} could not be read`, error).pipe(
            Effect.as(undefined),
          ),
        ),
      );
    const list = Effect.fn("Skills.list")(function* () {
      const workspace = yield* workspaces.open(workspaceId);
      const directory =
        yield* Schema.decodeUnknownEffect(DirectoryPath)(SKILLS_DIRECTORY);
      const snapshot = yield* workspace.listDirectory(directory);
      if (snapshot.status !== "ready") return [];
      const names = snapshot.directories
        .map((folder) => folder.slice(SKILLS_DIRECTORY.length + 1))
        .sort();
      const skills = yield* Effect.forEach(names, get, {
        concurrency: "unbounded",
      });
      return skills.filter((skill) => skill !== undefined);
    });
    const save = Effect.fn("Skills.save")(
      function* (draft: SkillDraft, replace: boolean) {
        const text = formatSkill(draft);
        const parsed = parseSkill(text);
        if (!parsed.ok)
          return yield* new SkillInvalid({
            name: draft.name,
            reason: parsed.reason,
          });
        const { name } = parsed.skill;
        const workspace = yield* workspaces.open(workspaceId);
        const relative = yield* Schema.decodeUnknownEffect(RelPath)(
          `${SKILLS_DIRECTORY}/${name}/SKILL.md`,
        );
        const current = yield* workspace.read(relative).pipe(
          Effect.map((file) => file.entry.hash),
          Effect.catchTag("EntryMissing", () => Effect.succeed(null)),
        );
        if (current !== null && !replace)
          return yield* new SkillExists({ name, path: relative });
        yield* workspace.write(relative, text, current);
        return {
          skill: { ...parsed.skill, path: relative },
          created: current === null,
        };
      },
      (effect, draft) =>
        effect.pipe(
          Effect.catchIf(
            (error) =>
              !(error instanceof SkillInvalid || error instanceof SkillExists),
            (cause) =>
              Effect.fail(new SkillWriteFailed({ name: draft.name, cause })),
          ),
        ),
    );
    return Skills.of({
      save,
      list: () =>
        list().pipe(
          Effect.catch((error) =>
            Effect.logWarning("Skills could not be listed", error).pipe(
              Effect.as([]),
            ),
          ),
        ),
      get,
    });
  }),
);

/**
 * Installs each shipped Skill missing from the default Workspace at startup.
 * Disk stays authoritative, as with workflows: edits survive restarts and a
 * deleted shipped Skill returns on the next startup.
 * @example yield* ensureDefaultSkills();
 */
export const ensureDefaultSkills = Effect.fn("Skills.ensureDefaults")(
  function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = fileURLToPath(new URL("./skills/", import.meta.url));
    const workspaceId = yield* Transactor.run(
      workspaceResource.transitions.getDefault(),
    );
    const workspace = yield* (yield* Workspaces).open(workspaceId);
    const names = yield* fs.readDirectory(directory);
    yield* Effect.forEach(
      names.filter((name) => Schema.is(SkillName)(name)),
      (name) =>
        Effect.gen(function* () {
          const relative = yield* Schema.decodeUnknownEffect(RelPath)(
            `${SKILLS_DIRECTORY}/${name}/SKILL.md`,
          );
          const source = yield* fs.readFileString(
            path.join(directory, name, "SKILL.md"),
          );
          yield* workspace.write(relative, source, null).pipe(
            // Create-only writes preserve existing files, including user edits.
            Effect.catchTag("EntryStale", () => Effect.void),
          );
        }),
      { concurrency: "unbounded", discard: true },
    );
  },
);
