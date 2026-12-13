// Purpose: Removes discarded provider content from a Message and republishes its transcript.
import { type Part } from "@openchart/server/agent/contracts/part";
import { type MessageInfo } from "@openchart/server/agent/contracts/message";
import { commit } from "@openchart/server/agent/session/commit";
import { Publisher } from "@openchart/server/agent/publisher/publisher";
import { messageStore } from "@openchart/server/agent/session/message/store";
import { assertExists } from "@openchart/utils/assert";
import { Effect } from "effect";

/**
 * Deletes Parts a provider discarded after emitting them (for example a Claude
 * response the CLI dropped and replaced), then publishes `transcript.updated`
 * so observers replace their transcript and later history omits the content.
 * Missing or foreign Part IDs are ignored; nothing is published when nothing
 * was removed. Call outside an existing transaction. The Processor owns which
 * Parts may be removed (never active ones) and the Message's exclusive access.
 *
 * @example
 * ```ts
 * const removed = yield* removeParts({ messageID, partIDs: [textPart.id] });
 * ```
 */
export const removeParts = Effect.fn("Message.removeParts")(function* (input: {
  readonly messageID: MessageInfo["id"];
  readonly partIDs: readonly Part["id"][];
}) {
  const publisher = yield* Publisher.Service;
  const result = yield* commit(
    (tx) =>
      Effect.gen(function* () {
        const info = yield* messageStore.getInfo(tx, input.messageID);
        assertExists(info, "Removed Parts require their Message");
        const removed = yield* messageStore.deleteParts(tx, input);
        return { sessionID: info.sessionID, removed };
      }),
    ({ sessionID, removed }) =>
      removed.length === 0
        ? Effect.void
        : publisher.publish({ type: "transcript.updated", sessionID }),
  );
  return result.removed;
});
