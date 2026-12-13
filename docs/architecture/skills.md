# Skills

A Skill is reusable instructions for one kind of task, saved as
`skills/<name>/SKILL.md` in the default Workspace. The format follows the
Agent Skills convention, so files written for other hosts load unchanged:

```markdown
---
name: create-skill
description: One line saying what it produces and when to use it.
argument-hint: <name> <what it should do>
---

Markdown instructions.
```

`name` is lowercase kebab-case (at most 64 characters) and must match the
folder. Extra files beside `SKILL.md` (templates, examples) are read by the
Agent when the instructions say so.

```mermaid
flowchart LR
  shipped[server/agent/skill/skills] -- create-only at startup --> folder[default Workspace skills/]
  user[User or Agent edits] --> folder
  folder --> list[Skills.list]
  list --> menu[/name slash commands/]
  list --> index[System prompt index]
  index -- skill tool --> body[Instructions]
  menu -- buildCommand --> part[skill ContextPart snapshot]
```

- **Slash command.** `/name args` builds one `skill` ContextPart holding the
  name, raw arguments and an instruction snapshot. The model sees the
  instructions framed as the user's chosen skill; the bubble shows `/name args`.
  The composer restores it as a command chip.
- **Automatic use.** Each step's system prompt lists Skill names and
  descriptions. When a request matches, the Agent calls the `skill` tool to read
  the current body.
- **Creating from chat.** The `save_skill` tool writes a Skill after checking
  it parses back to the same fields. It never overwrites unless asked to
  replace, uses the file's hash so concurrent edits are not lost, and stays on
  ask so the user approves every save. The shipped `/create-skill` uses it.
- **Settings → Skills.** Lists every Skill (shipped ones marked Built-in),
  opens its file in the Workspace, installs an uploaded `SKILL.md` byte for
  byte (asking before replacing), and deletes user Skill folders. Shipped
  Skills cannot be deleted there because startup restores them. The command
  menu refreshes after each install, delete or Session update.
- **Precedence.** Built-in slash commands keep their names; a Skill with the
  same name is listed for the Agent but not as a command.
- **Trust.** Skills are instructions only. Tools keep their normal permission
  checks, whatever a Skill says.
