// Purpose: Configure the registered market-data providers using the existing settings cards.
import { providerName } from "@openchart/feed";
import { ProviderId } from "@openchart/market";
import { useOutletContext } from "react-router";
import type { AppRouteContext } from "@openchart/app/app/route-context";
import { Card } from "@openchart/app/components/ui/settings/card";
import { useConfig } from "@openchart/app/hooks/use-config";
import { SettingsPage } from "./settings-page";
import { ProviderAccessControl } from "./provider-access";

// CCXT is the only registered market-data provider. Binance, Yahoo Finance
// and TradingView are retired; their controls (and the TradingView account in
// `tradingview-account.tsx`) return when their Providers are registered again.
const providerSettingsIds = ["ccxt"] as const;

/** Provider configuration stays visible independently of availability. @example <ProviderSettings /> */
export default function ProviderSettings() {
  const { transport } = useOutletContext<AppRouteContext>();
  const settings = useConfig(transport);
  return (
    <SettingsPage title="Data Providers" settings={settings}>
      <Card title="Data Providers">
        {settings.config
          ? providerSettingsIds.map((id) => {
              const name = providerName(ProviderId.make(id));
              return (
                <div
                  key={id}
                  className="flex items-center gap-4 border-b border-border/40 py-3 first:pt-0"
                >
                  <span className="min-w-0 flex-1 font-medium text-foreground">
                    {name}
                  </span>
                  <ProviderAccessControl
                    transport={transport}
                    id={id}
                    name={name}
                    enabled={settings.config!.providers[id].enabled}
                    disabled={settings.isSaving || !!settings.readError}
                    onChange={(enabled) =>
                      settings.update({ providers: { [id]: { enabled } } })
                    }
                  />
                </div>
              );
            })
          : null}
        {/* Elbstream's free logo terms require a visible link of at least 12pt (16px). */}
        <p className="pt-4 text-right text-base text-muted-foreground">
          Logos:{" "}
          <a
            href="https://elbstream.com"
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            Elbstream
          </a>
        </p>
      </Card>
    </SettingsPage>
  );
}
