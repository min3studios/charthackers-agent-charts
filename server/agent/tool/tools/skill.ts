// Purpose: Lets the Agent load a Workspace Skill's instructions by name.
import { Effect, Option, Schema } from "effect";
import * as Tool from "@openchart/server/agent/tool/tool";
import { Skills, SkillName } from "@openchart/server/agent/skill/skill";

const Parameters = Schema.Struct({ name: SkillName }).annotate({
  parseOptions: { onExcessProperty: "error" },
});

/**
 * Returns one Skill's instructions after permission, reading the file fresh so
 * edits apply at once. Unknown names return the available names instead of
 * failing; nothing is written.
 * @example const result = yield* tool.execute({ name: "create-heatmap" }, context);
 */
export const SkillTool = Tool.define(
  "skill",
  Effect.succeed({
    description:
      "Load a Skill's instructions by name. Skills are listed in the system prompt; load the matching one before starting the task it describes, then follow it.",
    parameters: Parameters,
    execute: Effect.fn("Skill.execute")(function* (
      input: typeof Parameters.Type,
      context: Tool.Context,
    ) {
      yield* context.ask({
        permission: "skill",
        patterns: [input.name],
        always: [input.name],
        metadata: { name: input.name },
      });
      const skills = yield* Effect.serviceOption(Skills);
      const skill = Option.isSome(skills)
        ? yield* skills.value.get(input.name)
        : undefined;
      if (!skill) {
        const names = Option.isSome(skills)
          ? (yield* skills.value.list()).map(({ name }) => name)
          : [];
        return {
          title: `Skill ${input.name}`,
          metadata: {},
          output: {
            type: "text" as const,
            value: `No skill named "${input.name}". Available: ${names.join(", ") || "none"}.`,
          },
        };
      }
      return {
        title: `Skill ${skill.name}`,
        metadata: {},
        output: {
          type: "text" as const,
          value: `<skill name=${JSON.stringify(skill.name)} path=${JSON.stringify(skill.path)}>\n${skill.instructions}\n</skill>`,
        },
      };
    }),
  }),
);

/**
 * System prompt section naming each Skill, or undefined when there are none.
 * Only names and descriptions are listed; the skill tool loads the body.
 * @example const section = skillIndex(yield* skills.list());
 */
export function skillIndex(
  skills: readonly { name: string; description: string }[],
) {
  if (skills.length === 0) return undefined;
  return [
    "Skills are reusable instructions saved in the default Workspace's skills/ folder (one skills/<name>/SKILL.md each).",
    "When a request matches a Skill's description, call the skill tool with its name before starting, then follow the returned instructions. Users can also run a Skill as /<name>.",
    "Available skills:",
    ...skills.map(({ name, description }) => `- ${name}: ${description}`),
  ].join("\n");
}
