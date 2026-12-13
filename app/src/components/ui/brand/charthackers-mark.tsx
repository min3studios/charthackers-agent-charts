// Purpose: Render the ChartHackers "CH" monogram used for compact brand placements.
import type { ComponentProps } from "react";

/**
 * Render the ChartHackers monogram: a ringed "CH" badge, matching the ChartAI
 * avatar on charthackers.com. Ring and letters follow `currentColor` (normally
 * `text-primary`); the badge tints its own fill from the same color. The
 * containing link or adjacent text supplies its accessible label.
 * @example
 * <ChartHackersMark className="size-6 text-primary" />
 */
export function ChartHackersMark(props: ComponentProps<"svg">) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" focusable="false" {...props}>
      <circle
        cx="16"
        cy="16"
        r="15"
        fill="currentColor"
        fillOpacity="0.12"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <text
        x="16"
        y="16"
        dy="0.36em"
        textAnchor="middle"
        fill="currentColor"
        fontFamily="var(--font-display)"
        fontSize="15"
        fontWeight="900"
        letterSpacing="0.5"
      >
        CH
      </text>
    </svg>
  );
}
