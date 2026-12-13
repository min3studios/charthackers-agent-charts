// Purpose: Make locale-formatted test output identical on every machine.

/**
 * Pins the process locale to en_US for Vitest. `Intl` without an explicit
 * locale follows the process locale, so tests asserting formatted numbers or
 * dates would otherwise depend on the developer's system (for example `1 250`
 * under en_ZA). Call it from a Vitest config before workers fork; they inherit
 * the environment. Only test runs are affected; the app still formats with each
 * user's locale. Does nothing outside Vitest.
 * @example
 * // vitest.config.ts
 * pinTestLocale();
 */
export function pinTestLocale(): void {
  if (!process.env.VITEST) return;
  process.env.LC_ALL = "en_US.UTF-8";
  process.env.LANG = "en_US.UTF-8";
}
