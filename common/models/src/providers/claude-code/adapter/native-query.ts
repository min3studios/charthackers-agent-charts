// Purpose: The adapter's single Claude Agent SDK query boundary, preserving native permission-mode inheritance.
import { query } from "@anthropic-ai/claude-agent-sdk";

/**
 * Starts a query whose omitted permission mode is resolved by Claude Code.
 * Explicit permissionMode options still take precedence over native settings.
 * @example
 * const request = nativeQuery({prompt: 'Hello', options: {model: 'sonnet'}});
 * try { for await (const message of request) console.log(message.type); }
 * finally { request.close(); }
 */
export function nativeQuery(
  request: Parameters<typeof query>[0],
): ReturnType<typeof query> {
  // Since SDK 0.3.346 an omitted permissionMode adds no --permission-mode flag,
  // so Claude Code applies its own permissions.defaultMode. Earlier releases
  // injected "default" unless a private runtime switch was set
  // (https://github.com/anthropics/claude-agent-sdk-typescript/issues/230).
  // native-query.test.ts checks the real SDK's process arguments so a future
  // upgrade cannot reintroduce the override silently.
  return query(request);
}
