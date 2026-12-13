---
name: create-skill
description: Create or update a reusable Skill (a saved set of instructions that also becomes a /slash command) from a description or from work done in this chat.
argument-hint: <name> <what the skill should do>
---

# Create a Skill

A Skill is one Markdown file at `skills/<name>/SKILL.md` in the default
Workspace. Saving it makes `/<name>` available in the composer and lists it for
the agent, so future requests that match its description load it automatically.

## Steps

1. Settle the name and purpose. The name is lowercase kebab-case, at most 64
   characters, starting with a letter (for example `create-orderflow-heatmap`).
   If the user gave no name, propose one. If a Skill with that name already
   exists, load it with the `skill` tool and update it rather than starting
   over; tell the user.
2. If the Skill captures work from this conversation, extract what made it
   succeed: the exact data sources and resolutions, Tea or widget code that
   passed checks, the checks that proved it worked, and mistakes to avoid.
3. Draft the fields for `save_skill`: `name`; `description`, one line saying
   what it produces and when to use it; optional `argumentHint`, such as
   `<symbol> [timeframe]`; and `instructions`, a Markdown body in this shape:

   ```markdown
   # <Title>

   ## Inputs

   What the arguments mean, their defaults, and what to ask when one is missing.

   ## Steps

   Numbered, concrete steps. Name the tools to use (tea_check, tea_run,
   save_widget, save_alert_rule, market_data, resource_read) and the files to
   read first (the Tea and widget guides in the documentation directory).

   ## Verify

   The checks that must pass before reporting success, with expected results.

   ## Output

   What to save, where, and what to tell the user.
   ```

4. Keep it focused on one task and under about 300 lines. Put reusable code in
   files beside `SKILL.md` (for example `skills/<name>/template.widget.tsx`)
   and tell the Skill to read them, instead of pasting large blocks.
5. Call `save_skill`. The user approves each save. Pass `replace: true` only
   when updating an existing Skill you loaded. If it reports a problem, fix
   the fields and call it again.
6. Tell the user they can run it as `/<name>`, what arguments it takes, and
   that requests matching its description will use it automatically.

## Rules

- Never put credentials, API keys or personal data in a Skill.
- Do not claim a Skill was tested unless you ran it in this conversation.
- A Skill gives instructions only; it never grants permissions.
