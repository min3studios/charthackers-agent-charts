// Purpose: Guards native permission-mode inheritance against the real Claude Agent SDK's process arguments.
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import { nativeQuery } from "./native-query";

let directory: string;
let executable: string;
let argvFile: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "claude-argv-"));
  argvFile = join(directory, "argv");
  executable = join(directory, "claude");
  // A stand-in CLI that appends each invocation's arguments, one per line,
  // then exits, so the real SDK builds and spawns its full command line
  // without a network call. A blank line separates invocations.
  await writeFile(
    executable,
    `#!/bin/sh\n{ for arg in "$@"; do printf '%s\\n' "$arg"; done; echo; } >> "${argvFile}"\nexit 1\n`,
  );
  await chmod(executable, 0o755);
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

/** Runs one query against the stand-in CLI and returns the arguments it received. */
async function spawnedArguments(
  options: Parameters<typeof nativeQuery>[0]["options"],
): Promise<string[]> {
  const request = nativeQuery({
    prompt: "Hello",
    options: { ...options, pathToClaudeCodeExecutable: executable },
  });
  try {
    // The stand-in exits before replying, so draining ends in an error.
    const messages = request[Symbol.asyncIterator]();
    while (!(await messages.next()).done);
  } catch {
    // The SDK reports the stand-in's early exit; only its arguments matter.
  } finally {
    request.close();
  }
  const invocations = (await readFile(argvFile, "utf8"))
    .split("\n\n")
    .map((invocation) => invocation.split("\n").filter(Boolean));
  // The conversation process is the invocation that carries the prompt stream.
  const conversation = invocations.find((argv) =>
    argv.includes("--input-format"),
  );
  if (!conversation)
    throw new Error(`No conversation spawn: ${JSON.stringify(invocations)}`);
  return conversation;
}

/** Reads a flag in either SDK form: `--name value` or `--name=value`. */
function flag(argv: string[], name: string): string | undefined {
  const joined = argv.find((arg) => arg.startsWith(`${name}=`));
  if (joined) return joined.slice(name.length + 1);
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

test.skipIf(process.platform === "win32")(
  "an omitted permission mode is left to Claude Code's own settings",
  async () => {
    const argv = await spawnedArguments({ model: "sonnet" });
    expect(flag(argv, "--model")).toBe("sonnet");
    expect(flag(argv, "--permission-mode")).toBeUndefined();
  },
);

test.skipIf(process.platform === "win32")(
  "an explicit permission mode reaches the CLI",
  async () => {
    const argv = await spawnedArguments({ permissionMode: "plan" });
    expect(flag(argv, "--permission-mode")).toBe("plan");
  },
);
