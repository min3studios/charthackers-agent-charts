# skill

Owns authored Skills: `skills/<name>/SKILL.md` files in the default Workspace.
See [Skills](../../../docs/architecture/skills.md).

- Disk is the only store; read fresh on every use, never cache bodies.
- `skills/` seeds missing shipped Skills at startup, create-only like workflow
  templates; user edits win and deleted ones return.
- Parsing is lenient (unknown front matter keys ignored) and never throws.
  Invalid files and folder/name mismatches are logged and skipped, so a broken
  Skill never blocks chat or the command menu.
- Slash commands: `command.ts` appends Skills after built-ins; built-in names
  win. A Skill command emits one `skill` ContextPart snapshotting its
  instructions, so history replays unchanged after edits.
- The Agent sees only names and descriptions in the system prompt and loads a
  body through the `skill` tool. Skills grant no permissions.
- `save` writes only drafts that parse back identically; it replaces only on
  request, with the read hash. `save_skill` stays on ask.
