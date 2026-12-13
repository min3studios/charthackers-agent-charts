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
   If the user gave no name, propose one. If `skills/<name>/SKILL.md` already
   exists, read it first and update it rather than starting over; tell the user.
2. If the Skill captures work from this conversation, extract what made it
   succeed: the exact data sources and resolutions, Tea or widget code that
   passed checks, the checks that proved it worked, and mistakes to avoid.
3. Write the file in this exact shape:

   ```markdown
   ---
   name: <name>
   description: <one sentence: what it produces and when to use it>
   argument-hint: <optional, e.g. <symbol> [timeframe]>
   ---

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
5. The folder name and the `name` field must match exactly, and the
   description must be a single line, or the Skill is ignored.
6. Read the file back to confirm it saved, then tell the user they can run it
   as `/<name>` and what arguments it takes.

## Rules

- Never put credentials, API keys or personal data in a Skill.
- Do not claim a Skill was tested unless you ran it in this conversation.
- A Skill gives instructions only; it never grants permissions.
