// Purpose: Owns expected Skill save failures.
import { Schema } from "effect";

/** The Skill would not load: bad name, description or empty instructions. */
export class SkillInvalid extends Schema.TaggedError<SkillInvalid>()(
  "Skill.Invalid",
  { name: Schema.String, reason: Schema.String },
) {}

/** A Skill with this name exists and the caller did not ask to replace it. */
export class SkillExists extends Schema.TaggedError<SkillExists>()(
  "Skill.Exists",
  { name: Schema.String, path: Schema.String },
) {}

/** The Workspace refused or failed the write. */
export class SkillWriteFailed extends Schema.TaggedError<SkillWriteFailed>()(
  "Skill.WriteFailed",
  { name: Schema.String, cause: Schema.Defect() },
) {}
