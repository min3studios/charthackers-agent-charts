// Purpose: Pins the complete native runtime artifacts shipped with this app release.
import type { NativeProviderID } from "@openchart/models/model-tiers";

/** Immutable download contract; the artifact host is never an updater. */
export interface RuntimeArtifact {
  readonly version: string;
  readonly url: string;
  /** SRI `sha512-<base64>` of the downloaded archive. */
  readonly integrity: string;
  /**
   * Archive shape: `npm` tarballs keep every entry under `package/`, which
   * installation strips; `flat` release archives keep entries at the root.
   */
  readonly layout: "npm" | "flat";
  /** Path of the CLI inside the installed payload. */
  readonly executable: string;
  /**
   * Set when the archive ships the CLI compressed at `<executable>.br`, as
   * Grok's npm packages do for their postinstall script. Installation
   * decompresses it to `executable` and removes the compressed copy.
   */
  readonly compression?: "brotli";
}
/** App-pinned archives per runtime id and `<platform>-<arch>`. */
export type RuntimeManifest<Id extends string> = Readonly<
  Record<Id, Readonly<Record<string, RuntimeArtifact>>>
>;
/**
 * Platform-specific pins. Update Claude SDK dependencies together with its artifacts.
 * Antigravity publishes GitHub release archives; Windows ships zip archives and
 * sign-in needs a POSIX pseudo-terminal, so it has no Windows pin. Grok's npm
 * platform packages ship the CLI Brotli-compressed.
 */
export const PROVIDER_MANIFEST: RuntimeManifest<NativeProviderID> = {
  codex: {
    "darwin-arm64": {
      version: "0.177.4",
      url: "https://registry.npmjs.org/@openai/codex/-/codex-0.177.4-darwin-arm64.tgz",
      integrity:
        "sha512-3oTLmYi96o82dAFaxdxj0k1csY1Jw4if54aIrYUB1rE5UWNPv/mLzCQW9R4HjsVkuAOn4PUltYc41IJMDBh/9Q==",
      layout: "npm",
      executable: "vendor/aarch64-apple-darwin/bin/codex",
    },
    "darwin-x64": {
      version: "0.177.4",
      url: "https://registry.npmjs.org/@openai/codex/-/codex-0.177.4-darwin-x64.tgz",
      integrity:
        "sha512-bOV0V5q7fUYrZngA2WTbhifGigA1OR4ihub5oBkiokG8uBtoeBoZm7cg4icYQPhqpcB/tuR2doKMa9xZKSFpuQ==",
      layout: "npm",
      executable: "vendor/x86_64-apple-darwin/bin/codex",
    },
    "linux-arm64": {
      version: "0.177.4",
      url: "https://registry.npmjs.org/@openai/codex/-/codex-0.177.4-linux-arm64.tgz",
      integrity:
        "sha512-vjnkpPe0ZsQRgJSin3gjQ7pxkwXwjNKl6JCVna1aATurelz76ezktRGvjhkZY+T8GK/bGsjFiBgVAtOXt1nM1Q==",
      layout: "npm",
      executable: "vendor/aarch64-unknown-linux-musl/bin/codex",
    },
    "linux-x64": {
      version: "0.177.4",
      url: "https://registry.npmjs.org/@openai/codex/-/codex-0.177.4-linux-x64.tgz",
      integrity:
        "sha512-DRvCCqRt4krDATyxcEYVHHniCshGkSlDOAyZXp0APe1y9F3ZFlDnNKZSnGVtQVUPhjR/h5t4GeT8jCp/kUnfFw==",
      layout: "npm",
      executable: "vendor/x86_64-unknown-linux-musl/bin/codex",
    },
    "win32-arm64": {
      version: "0.177.4",
      url: "https://registry.npmjs.org/@openai/codex/-/codex-0.177.4-win32-arm64.tgz",
      integrity:
        "sha512-c4edkyME8PO+dq1lz5W9KsEqjcnGG3YpOS/lHKqgw0G9N9YMiRkAxHGlXVcA8xpVyl1rO3hYeLrN4vDWHNdAhg==",
      layout: "npm",
      executable: "vendor/aarch64-pc-windows-msvc/bin/codex.exe",
    },
    "win32-x64": {
      version: "0.177.4",
      url: "https://registry.npmjs.org/@openai/codex/-/codex-0.177.4-win32-x64.tgz",
      integrity:
        "sha512-DYswDG//5F6E1/a5g16ymZV5lx5/zdhiY0tIMGqj2mYOD2/LO3/ymubqjP/HFdMfYv3Lx30mYrz8Fx/YscL+dg==",
      layout: "npm",
      executable: "vendor/x86_64-pc-windows-msvc/bin/codex.exe",
    },
  },
  "claude-code": {
    "darwin-arm64": {
      version: "2.1.346",
      url: "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-arm64/-/claude-agent-sdk-darwin-arm64-0.3.346.tgz",
      integrity:
        "sha512-dgpZvJPNB1QwztBSXsibH6nCFCc/XqT5+VI+GFxXle87+dU3HsWCSfA4aRPDkZnNxNBP1JQgnYJPfcNAjhmxLA==",
      layout: "npm",
      executable: "claude",
    },
    "darwin-x64": {
      version: "2.1.346",
      url: "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-x64/-/claude-agent-sdk-darwin-x64-0.3.346.tgz",
      integrity:
        "sha512-0lTc7hpaeb0kZxQJb/TkLx3FBwwwPYZsPsKpGbDgGtZDB2nAt2Eae/+EFnv8E8GD48sCpermub6QVqlB1qisvA==",
      layout: "npm",
      executable: "claude",
    },
    "linux-arm64": {
      version: "2.1.346",
      url: "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-arm64/-/claude-agent-sdk-linux-arm64-0.3.346.tgz",
      integrity:
        "sha512-KSK8+Ca6nPWW7FzmM49Q/G7xr62HOdz/cNZXQldhx0+xzOPx++mGGJpBOJo7dGQmWTbhJIcLb8t6SyUudqV2vg==",
      layout: "npm",
      executable: "claude",
    },
    "linux-x64": {
      version: "2.1.346",
      url: "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-x64/-/claude-agent-sdk-linux-x64-0.3.346.tgz",
      integrity:
        "sha512-Ow0f4RksQnKRG1zPh9nevFpmY+fn8Z+VOaHAy6z7AB8TZF7qb0UVSaxrrpBnPcJHdigYEXNr9Q71RRjDQWZ86w==",
      layout: "npm",
      executable: "claude",
    },
    "win32-arm64": {
      version: "2.1.346",
      url: "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-arm64/-/claude-agent-sdk-win32-arm64-0.3.346.tgz",
      integrity:
        "sha512-5tNmIIIiF8WrBMXt4t6VZG4iR/XuQ4aSnpARX+knObQ1bw/7bZsaIl5vtiiyS3HutuAHvLWwk5Rj/Kv6DEDL8g==",
      layout: "npm",
      executable: "claude.exe",
    },
    "win32-x64": {
      version: "2.1.346",
      url: "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-x64/-/claude-agent-sdk-win32-x64-0.3.346.tgz",
      integrity:
        "sha512-tYSWg3jXclYsZMFszL03jt7MqnF4wRnu4tdqLoeAfJ7x+zLMZbR8QHkbU2I61vppWgAFRnDCb9O989C+zb8paQ==",
      layout: "npm",
      executable: "claude.exe",
    },
  },
  antigravity: {
    "darwin-arm64": {
      version: "1.2.16",
      url: "https://github.com/google-antigravity/antigravity-cli/releases/download/1.2.16/agy_cli_mac_arm64.tar.gz",
      integrity:
        "sha512-g0pi3Jcs/fCc2wAce6ebtbya5azbqL2cTSk5BFt24Zyb227qxY7Yih3qoWcPyTNe7hhIL+LzJgPngiTelXOw/g==",
      layout: "flat",
      executable: "antigravity",
    },
    "darwin-x64": {
      version: "1.2.16",
      url: "https://github.com/google-antigravity/antigravity-cli/releases/download/1.2.16/agy_cli_mac_x64.tar.gz",
      integrity:
        "sha512-C9EfuvRIr8Z13eNhODsAsDQSpxzroD9sooq+o8jRlGJMFKtnyTkOJnG1BV7FgY7EPLVas9jSnFd8u6kXyoRrNw==",
      layout: "flat",
      executable: "antigravity",
    },
    "linux-arm64": {
      version: "1.2.16",
      url: "https://github.com/google-antigravity/antigravity-cli/releases/download/1.2.16/agy_cli_linux_arm64_musl.tar.gz",
      integrity:
        "sha512-P175UjZbWMNY7Xngu2F2ixev39j9AMz9ObBvUHicjABpiQz4hYPg7foZTB3dlkAhHwKo2qxYpB+b1zuseG5BTA==",
      layout: "flat",
      executable: "antigravity",
    },
    "linux-x64": {
      version: "1.2.16",
      url: "https://github.com/google-antigravity/antigravity-cli/releases/download/1.2.16/agy_cli_linux_x64_musl.tar.gz",
      integrity:
        "sha512-R6EmFhOT0fqXjqOl3g5zcJpJ07dRopnFZvyYVV/Zh3ZNmFJjHpLMnQrDE+n/C4aHiOhZb9JG/kFFg/eKpYJ+HA==",
      layout: "flat",
      executable: "antigravity",
    },
  },
  grok: {
    "darwin-arm64": {
      version: "1.0.62",
      url: "https://registry.npmjs.org/@xai-official/grok-darwin-arm64/-/grok-darwin-arm64-1.0.62.tgz",
      integrity:
        "sha512-RSfT2HoNR9lN7ji6lR2HC9Sz0DJLKTCPRXGtQFL4XDmZU+SFLZ8DzKKbqIfS+odHVQ2FnSLaBGud8Os8ghYpdA==",
      layout: "npm",
      executable: "bin/grok",
      compression: "brotli",
    },
    "darwin-x64": {
      version: "1.0.62",
      url: "https://registry.npmjs.org/@xai-official/grok-darwin-x64/-/grok-darwin-x64-1.0.62.tgz",
      integrity:
        "sha512-RrzCeHkEFkC7DhU2hTuMe3jKMaLqfFLaGAhUyVPvFOrdEJAehk20VF5M9VLISKVUQrQTO82gwqd/ib83Da+wtg==",
      layout: "npm",
      executable: "bin/grok",
      compression: "brotli",
    },
    "linux-arm64": {
      version: "1.0.62",
      url: "https://registry.npmjs.org/@xai-official/grok-linux-arm64/-/grok-linux-arm64-1.0.62.tgz",
      integrity:
        "sha512-IyxJjZzL8joNPLw/qx9TN4zoSA0vgXIZbOLptadLrP3lOrUV5TzpYT/EwhM9GhHxQGmovrm9oJFbuB+WYeTujQ==",
      layout: "npm",
      executable: "bin/grok",
      compression: "brotli",
    },
    "linux-x64": {
      version: "1.0.62",
      url: "https://registry.npmjs.org/@xai-official/grok-linux-x64/-/grok-linux-x64-1.0.62.tgz",
      integrity:
        "sha512-MsqDUf0rryWKchpO7TBFY/npVTKiBF/4zarOXzBOqd0YVpnSs9P0tZmZdXQ0o95s9e4FTvpy/CgUbuOsiqkyVA==",
      layout: "npm",
      executable: "bin/grok",
      compression: "brotli",
    },
    "win32-arm64": {
      version: "1.0.62",
      url: "https://registry.npmjs.org/@xai-official/grok-win32-arm64/-/grok-win32-arm64-1.0.62.tgz",
      integrity:
        "sha512-X9lRub7ybnGGvtWd5FKO8z8YCQ4SrNRpFrjY2IwcVgbIguVr1VVeLskWwpvASC5cTe7NfMHAMlq8JIQ/NbuZig==",
      layout: "npm",
      executable: "bin/grok.exe",
      compression: "brotli",
    },
    "win32-x64": {
      version: "1.0.62",
      url: "https://registry.npmjs.org/@xai-official/grok-win32-x64/-/grok-win32-x64-1.0.62.tgz",
      integrity:
        "sha512-y03RgVwg13rjXPTPVroDmAKP9H+gJK+2MC8xJgNKRw9aV3wS4eEMqWH3kUyxyBw93zlAPvDWCgSNmDg1j1d2Yw==",
      layout: "npm",
      executable: "bin/grok.exe",
      compression: "brotli",
    },
  },
};
