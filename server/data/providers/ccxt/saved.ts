// Purpose: Read and atomically replace this Provider's saved JSON cache files.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { Effect, Schema } from "effect";

/** A saved file decoded by `json`, or undefined when there is no path or the
 * file is missing or unreadable: either only means nothing is saved yet.
 * @example const saved = yield* readSaved(path, Schema.fromJsonString(Saved));
 */
export const readSaved = <A>(
  path: string | undefined,
  json: Schema.Codec<A, string>,
): Effect.Effect<A | undefined> =>
  path === undefined
    ? Effect.succeed(undefined)
    : Effect.tryPromise(() => readFile(path, "utf8")).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(json)),
        Effect.orElseSucceed(() => undefined),
      );

/** Counts writes to give each temporary file its own name. */
let saves = 0;

/** Replace `path` with `value` as JSON through a temporary file and rename,
 * so readers never see a partial file. Without a path nothing is saved;
 * failures are logged as `what` with `context` and never fail the caller.
 * @example yield* saveAtomically(path, { version: 1, rows }, "CCXT market catalog", { exchange });
 */
export const saveAtomically = (
  path: string | undefined,
  value: unknown,
  what: string,
  context: Readonly<Record<string, unknown>>,
): Effect.Effect<void> => {
  if (path === undefined) return Effect.void;
  // Unique per write, so overlapping saves of one path never share a file.
  const temporary = `${path}.${process.pid}.${(saves += 1)}.tmp`;
  return Effect.tryPromise(async () => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(temporary, JSON.stringify(value), "utf8");
    await rename(temporary, path);
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(`${what} was not saved`, context, cause),
    ),
  );
};
