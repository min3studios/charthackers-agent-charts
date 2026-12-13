// Purpose: Lists slash commands and builds prompt Parts without submitting them.
import { Effect, Option, Schema } from "effect";
import type { AgentPromptPartInput } from "@openchart/server/agent/contracts/agent-prompt-input";
import { catalog, definitions } from "./catalog";
import {
  InvalidCommandInput,
  UnknownCommand,
  UnsupportedCommandPart,
} from "./errors";
import { hints } from "./template";
import type { Definition } from "./definition";
import { Skills, type Skill } from "@openchart/server/agent/skill/skill";

/** Arguments for constructing Parts, independent of a Session or prompt submission. */
export const BuildCommandRequest = Schema.Struct({
  command: Schema.String.check(Schema.isMinLength(1)),
  arguments: Schema.String,
}).annotate({ parseOptions: { onExcessProperty: "error" } });

// Skills are optional so hosts and tests without a Workspace keep the built-ins.
const listSkills = Effect.serviceOption(Skills).pipe(
  Effect.flatMap(
    Option.match({
      onNone: () => Effect.succeed([] as readonly Skill[]),
      onSome: (skills) => skills.list(),
    }),
  ),
);

const findSkill = (name: string) =>
  catalog.has(name)
    ? Effect.succeed(undefined)
    : Effect.serviceOption(Skills).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeed(undefined),
            onSome: (skills) => skills.get(name),
          }),
        ),
      );

/**
 * Returns serializable menu data, never executable builders: the built-in
 * commands, then each Workspace Skill whose name no built-in already uses.
 * @example const commands = yield* listCommands();
 */
export const listCommands = Effect.fn("Command.list")(function* () {
  const skills = yield* listSkills;
  return [
    ...definitions.map(
      ({ name, type, description, argumentHint, template }: Definition) => ({
        name,
        type: type as Definition["type"] | "skill",
        description,
        argumentHint,
        hints: hints(template),
      }),
    ),
    ...skills
      .filter((skill) => !catalog.has(skill.name))
      .map((skill) => ({
        name: skill.name,
        type: "skill" as const,
        description: skill.description,
        argumentHint: skill.argumentHint,
        hints: [] as ReturnType<typeof hints>,
      })),
  ];
});

/**
 * Builds serializable input Parts using the command's argument schema.
 * Unknown commands and invalid arguments fail without model or storage I/O.
 * Callers assemble a complete prompt and submit it through agent.prompt.
 * @example const parts = yield* buildCommand({command: 'best-of-n', arguments: '3 research Google'});
 */
export const buildCommand = Effect.fn("Command.build")(
  function* (request: typeof BuildCommandRequest.Type) {
    const definition = catalog.get(request.command);
    if (definition) return yield* definition.build(request.arguments);
    // A Skill snapshots its instructions with the raw argument text.
    const skill = yield* findSkill(request.command);
    if (!skill) return yield* new UnknownCommand({ name: request.command });
    return [
      {
        type: "context" as const,
        context: {
          kind: "skill" as const,
          name: skill.name,
          arguments: request.arguments.trim(),
          instructions: skill.instructions,
        },
      },
    ] satisfies AgentPromptPartInput[];
  },
  (effect, request) =>
    effect.pipe(
      Effect.catchTag("SchemaError", (error) =>
        Effect.fail(
          new InvalidCommandInput({
            name: request.command,
            detail: error.message,
          }),
        ),
      ),
    ),
);

/**
 * Restores a composer command Part to canonical editable arguments. Recompiles
 * at the command owner to reject any information loss, including extra fields.
 * Unsupported Parts fail without creating a Session or performing storage I/O.
 * @example const command = yield* restoreCommand({type: 'compaction', auto: false});
 */
export const restoreCommand = Effect.fn("Command.restore")(function* (
  part: AgentPromptPartInput,
) {
  if (part.type === "context" && part.context.kind === "skill")
    return { command: part.context.name, arguments: part.context.arguments };
  for (const definition of definitions) {
    const args = yield* definition.restoreArgumentsFromParts([part]);
    if (args === undefined) continue;
    return { command: definition.name, arguments: args };
  }
  return yield* new UnsupportedCommandPart({});
});
