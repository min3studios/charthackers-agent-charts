// Purpose: Place each Settings section in the shared section frame with Config status.
// The frame and rail live in app/section-page.
import {
  Bell,
  CreditCard,
  Database,
  Palette,
  ScrollText,
  SlidersHorizontal,
  Sparkles,
  UserRound,
} from "lucide-react";
import type { ReactNode } from "react";

import { SectionPage } from "@openchart/app/app/section-page";
import { Button } from "@openchart/app/components/ui/button";
import { Card, CardItem } from "@openchart/app/components/ui/settings/card";
import type { useConfig } from "@openchart/app/hooks/use-config";
import { ACCOUNTS_ENABLED } from "@openchart/app/features/account/accounts-enabled";

const accountSections = [
  { path: "/app/settings/profile", title: "Profile", icon: UserRound },
  {
    path: "/app/settings/subscription",
    title: "Subscription",
    icon: CreditCard,
  },
] as const;

/** UI navigation metadata; section names and ordering are not user configuration. Account sections appear only when ACCOUNTS_ENABLED. */
export const settingsSections = [
  ...(ACCOUNTS_ENABLED ? accountSections : []),
  { path: "/app/settings/interface", title: "Appearance", icon: Palette },
  { path: "/app/settings/alerts", title: "Alerts", icon: Bell },
  { path: "/app/settings/models", title: "Models", icon: SlidersHorizontal },
  { path: "/app/settings/skills", title: "Skills", icon: Sparkles },
  { path: "/app/settings/providers", title: "Data Providers", icon: Database },
  { path: "/app/settings/changelog", title: "Changelog", icon: ScrollText },
] as const;

/** The two Settings panes follow the persistent application sidebar. @example <SettingsPage title="Appearance" settings={settings}>{content}</SettingsPage> */
export function SettingsPage({
  title,
  settings,
  children,
}: {
  title: string;
  settings?: ReturnType<typeof useConfig>;
  children: ReactNode;
}) {
  return (
    <SectionPage
      heading="Settings"
      label={`${title} settings`}
      sections={settingsSections}
      status={
        settings?.isSaving || settings?.isSaved ? (
          <span role="status" className="text-xs text-muted-foreground">
            {settings.isSaving ? "Saving…" : "Saved."}
          </span>
        ) : null
      }
    >
      {settings?.isLoading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading settings…
        </p>
      ) : null}
      {settings?.readError ? (
        <Card>
          <div role="alert">
            <CardItem
              title="Couldn’t refresh settings."
              description={
                settings.config
                  ? "The values shown may be out of date."
                  : "Try reading the settings again."
              }
              actions={
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void settings.refresh();
                  }}
                >
                  Retry
                </Button>
              }
            />
          </div>
        </Card>
      ) : null}

      {children}
    </SectionPage>
  );
}
