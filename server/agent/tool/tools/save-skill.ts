// Purpose: Lets the Agent save a validated Skill to the default Workspace after user approval.
import { Effect, Option, Schema } from "effect";
import * as Tool from "@openchart/server/agent/tool/tool";
import { Skills, SkillName } from "@openchart/server/agent/skill/skill";

const Parameters = Schema.Struct({
  name: SkillName,
  description: Schema.String,
  argumentHint: Schema.optional(Schema.String),
  instructions: Schema.String,
  replace: Schema.optional(Schema.Boolean),
}).annotate({ parseOptions: { onExcessProperty: "error" } });

const text = (title: string, value: string) => ({
  title,
  metadata: {},
  output: { type: "text" as const, value },
});

/**
 * Writes `skills/<name>/SKILL.md` in the default Workspace. The analyst
 * profile leaves `save_skill` on ask, so the user approves every save: a Skill
 * steers future chats. Invalid drafts and unrequested overwrites return
 * guidance and write nothing; cancellation and permission outcomes propagate.
 * @example const result = yield* tool.execute({ name: "scalp-levels", description, instructions }, context);
 */
export const SaveSkillTool = Tool.define(
  "save_skill",
  Effect.succeed({
    description:
      "Save a Skill: reusable instructions that become the /<name> slash command and are offered for matching requests. Use after the user asks to create or update a Skill. description is one line saying what it produces and when to use it; instructions is the Markdown body. Set replace only to update an existing Skill you have read.",
    parameters: Parameters,
    execute: Effect.fn("SaveSkill.execute")(function* (
      input: typeof Parameters.Type,
      context: Tool.Context,
    ) {
      yield* context.ask({
        permission: "save_skill",
        patterns: [input.name],
        always: [input.name],
        metadata: {
          name: input.name,
          description: input.description,
          replace: input.replace ?? false,
        },
      });
      const skills = yield* Effect.serviceOption(Skills);
      if (Option.isNone(skills))
        return text("Save skill", "Skills are unavailable in this host.");
      return yield* skills.value
        .save(
          {
            name: input.name,
            description: input.description,
            instructions: input.instructions,
            ...(input.argumentHint ? { argumentHint: input.argumentHint } : {}),
          },
          input.replace ?? false,
        )
        .pipe(
          Effect.map(({ skill, created }) =>
            text(
              `Skill ${skill.name}`,
              `${created ? "Created" : "Updated"} ${skill.path}. The user can run it as /${skill.name}${skill.argumentHint ? ` ${skill.argumentHint}` : ""}.`,
            ),
          ),
          Effect.catchTags({
            "Skill.Invalid": (error) =>
              Effect.succeed(
                text(
                  "Save skill",
                  `Not saved: ${error.reason}. Names are lowercase kebab-case; description and instructions are required.`,
                ),
              ),
            "Skill.Exists": (error) =>
              Effect.succeed(
                text(
                  "Save skill",
                  `Not saved: ${error.path} already exists. Load it with the skill tool, merge your changes, and save again with replace: true if the user wants it updated.`,
                ),
              ),
            "Skill.WriteFailed": (error) =>
              Effect.succeed(
                text(
                  "Save skill",
                  `Not saved: the Workspace write failed (${String(error.cause)}). Read the file and retry.`,
                ),
              ),
          }),
        );
    }),
  }),
);
