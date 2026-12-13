// Purpose: One switch for showing OpenChart account (Clerk) entry points.

/**
 * Whether the app shows OpenChart account entry points: the sidebar "Sign in" /
 * Profile button and the Profile and Subscription settings pages. Off in the
 * ChartHackers build: OpenChart accounts only managed the retired OpenChart
 * Cloud, and model connectors and data providers work without one. The account
 * code, routes and Clerk wiring stay intact, so a future ChartHackers login can
 * turn this back on.
 * @example if (ACCOUNTS_ENABLED) return <AccountButton />;
 */
export const ACCOUNTS_ENABLED = false;
