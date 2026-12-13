// Purpose: Offer the ChartHackers community and the upstream OpenChart repository from the sidebar account row.
import { communityUrls } from "@openchart/app/app/community-urls";
import { ChartHackersMark } from "@openchart/app/components/ui/brand/charthackers-mark";
import { GitHubMark } from "@openchart/app/components/ui/brand/github-mark";
import { Button } from "@openchart/app/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@openchart/app/components/ui/tooltip";
import { cn } from "@openchart/app/utils/cn";

// The ChartHackers mark uses the brand green; GitHub's is monochrome and follows the text.
const links = [
  { label: "ChartHackers", url: communityUrls.chartHackers, Mark: GreenMark },
  { label: "Built on OpenChart", url: communityUrls.github, Mark: GitHubMark },
];

function GreenMark({ className }: { className?: string }) {
  return <ChartHackersMark className={cn(className, "text-primary")} />;
}

/** Solid brand links that open in the system browser; Desktop routes new windows outside the app. @example <AccountButton actions={<CommunityLinks />} /> */
export function CommunityLinks() {
  return links.map(({ label, url, Mark }) => (
    <Tooltip key={label}>
      <TooltipTrigger asChild>
        <Button asChild variant="ghost" size="icon-sm">
          <a href={url} target="_blank" rel="noreferrer" aria-label={label}>
            <Mark className="size-4" />
          </a>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  ));
}
