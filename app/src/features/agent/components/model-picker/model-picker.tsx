// Purpose: Supply OpenChart model choices to the assistant-ui model selector.
import { ChevronRightIcon, Loader2Icon } from "lucide-react";
import { useState, type ComponentProps } from "react";
import { Button } from "@openchart/app/components/ui/button";
import { useAgentContext } from "@openchart/app/lib/agent/provider";
import { nativeProviderBrand } from "@openchart/app/lib/agent/native-provider-brands";
import {
  ModelSelectorRoot,
  ModelSelectorTrigger,
  ModelSelectorContent,
  ModelSelectorList,
  ModelSelectorEmpty,
  ModelSelectorGroup,
  ModelSelectorItem,
  ModelSelectorEffort,
} from "@openchart/app/components/ui/model-selector/model-selector";
import {
  isModelMenuOption,
  isMoreModelOption,
} from "@openchart/app/lib/agent/model-selection";
import { cn } from "@openchart/app/utils/cn";
import type {
  ModelSelection,
  AgentClient,
} from "@openchart/app/lib/agent/client";

type Providers = Awaited<ReturnType<AgentClient["models"]>>;

function isInstallingProvider(
  providerSetup: ReturnType<typeof useAgentContext>["agent"]["providerSetup"],
) {
  return providerSetup.some(
    ({ data }) => data?.status === "running" && data.action === "install",
  );
}

/** Reuse the shared Agent catalog and its loading/error handling for a controlled model choice.
 * @example <AgentModelPicker model={model} onChange={setModel} />
 */
export function AgentModelPicker({
  model,
  onChange,
  disabled = false,
}: Pick<
  ComponentProps<typeof ModelPicker>,
  "model" | "onChange" | "disabled"
>) {
  const {
    agent: { modelProviders, providerSetup },
  } = useAgentContext();
  return (
    <>
      <ModelPicker
        providers={modelProviders.data ?? []}
        model={model}
        onChange={onChange}
        loading={modelProviders.isPending}
        disabled={disabled}
        settingUp={isInstallingProvider(providerSetup)}
      />
      {modelProviders.isError ? (
        <p className="w-full text-sm text-destructive">
          <Button
            type="button"
            variant="link"
            className="h-auto p-0 text-inherit"
            disabled={disabled}
            onClick={() => void modelProviders.refetch()}
          >
            Retry models
          </Button>
        </p>
      ) : null}
    </>
  );
}

/** Chooses the current conversation's next prompt model; accepted prompts stay unchanged. A logo rail switches between providers, so the list shows one provider's tier picks plus a collapsed "More models" section. @example <ModelPicker providers={providers} model={model} onChange={select} /> */
export function ModelPicker({
  providers,
  model,
  onChange,
  loading = false,
  disabled = false,
  settingUp = false,
}: {
  providers: Providers;
  model?: ModelSelection;
  onChange: (model: ModelSelection) => void;
  loading?: boolean;
  disabled?: boolean;
  settingUp?: boolean;
}) {
  const models = providers.flatMap((provider) => {
    const Logo = nativeProviderBrand(provider.id)?.Logo;
    return provider.models.map((entry) => ({
      // Model IDs are unique within a provider, not across the whole catalog.
      id: JSON.stringify([provider.id, entry.id]),
      providerID: provider.id,
      name: entry.name || entry.id,
      // Native names can repeat (e.g. a 1M-context variant), so extra models show their ID.
      description:
        isMoreModelOption(entry) && entry.name && entry.name !== entry.id
          ? entry.id
          : undefined,
      icon: Logo ? <Logo /> : undefined,
      visible: isModelMenuOption(entry),
      more: isMoreModelOption(entry),
      selection: { providerID: provider.id, modelID: entry.id },
      efforts: entry.availableVariants?.length
        ? [
            { id: "", name: "Default" },
            ...entry.availableVariants.map((variant) => ({
              id: variant,
              name: variant,
            })),
          ]
        : undefined,
    }));
  });
  const listed = providers.filter((provider) =>
    models.some(
      (entry) =>
        entry.providerID === provider.id && (entry.visible || entry.more),
    ),
  );
  // Browsing another provider is transient; each selection returns to its provider.
  const [browsing, setBrowsing] = useState<string>();
  const activeID =
    (browsing && listed.some(({ id }) => id === browsing) && browsing) ||
    (model && listed.some(({ id }) => id === model.providerID)
      ? model.providerID
      : listed[0]?.id);
  const active = listed.find(({ id }) => id === activeID);
  const shown = models.filter((entry) => entry.providerID === activeID);
  const tiers = shown.filter((entry) => entry.visible);
  const more = shown.filter((entry) => entry.more);
  // More models starts collapsed so each provider stays short. It opens by
  // itself only when the current model lives there; the toggle always wins.
  const [moreToggled, setMoreToggled] = useState<boolean>();
  const selectedIsMore = more.some(
    (entry) =>
      model && entry.id === JSON.stringify([model.providerID, model.modelID]),
  );
  const moreOpen = moreToggled ?? selectedIsMore;
  // In another provider's pane, efforts are chosen before the model: offer
  // every effort its models support, and apply the choice on selection.
  const browsingOther = model?.providerID !== activeID;
  const [pendingEffort, setPendingEffort] = useState("");
  const browsedEfforts = [
    ...new Map(
      shown
        .filter((entry) => entry.visible || entry.more)
        .flatMap((entry) => entry.efforts ?? [])
        .map((option) => [option.id, option] as const),
    ).values(),
  ];
  return (
    <ModelSelectorRoot
      models={models}
      // Keep an unavailable choice empty; undefined would select the first model.
      value={model ? JSON.stringify([model.providerID, model.modelID]) : ""}
      onValueChange={(id) => {
        const selected = models.find((entry) => entry.id === id);
        if (!selected) return;
        // An effort chosen while browsing applies when the model supports it.
        const supported =
          browsingOther &&
          pendingEffort &&
          selected.efforts?.some((option) => option.id === pendingEffort);
        setBrowsing(undefined);
        setMoreToggled(undefined);
        setPendingEffort("");
        onChange({
          ...selected.selection,
          ...(supported ? { selectedVariant: pendingEffort } : {}),
        });
      }}
      effort={model?.selectedVariant ?? ""}
      onEffortChange={(selectedVariant) => {
        if (model)
          onChange({
            providerID: model.providerID,
            modelID: model.modelID,
            ...(selectedVariant ? { selectedVariant } : {}),
          });
      }}
    >
      <ModelSelectorTrigger
        variant="ghost"
        size="sm"
        className="min-w-0 max-w-full"
        disabled={loading || disabled}
      >
        {settingUp ? (
          <span role="status" className="inline-flex items-center gap-1.5">
            <Loader2Icon className="size-3.5 animate-spin motion-reduce:animate-none" />
            Setting up…
          </span>
        ) : undefined}
      </ModelSelectorTrigger>
      {/* Providers can expose more effort levels than fit on one row. */}
      <ModelSelectorContent
        searchable={false}
        className="w-80 [&_[role=radiogroup]]:flex-wrap"
      >
        <div className="flex max-h-[min(24rem,60vh)] min-h-0">
          {listed.length > 1 ? (
            <div
              role="group"
              aria-label="Providers"
              className="flex shrink-0 flex-col gap-1 border-e border-border p-1.5"
            >
              {listed.map((provider) => {
                const Logo = nativeProviderBrand(provider.id)?.Logo;
                const current = provider.id === activeID;
                return (
                  <button
                    key={provider.id}
                    type="button"
                    aria-label={provider.name}
                    aria-pressed={current}
                    title={provider.name}
                    onClick={() => {
                      setBrowsing(provider.id);
                      setMoreToggled(undefined);
                      setPendingEffort("");
                    }}
                    className={cn(
                      "relative flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none [&_svg]:size-4",
                      current && "bg-accent text-accent-foreground",
                    )}
                  >
                    {Logo ? (
                      <Logo />
                    ) : (
                      <span className="text-xs font-medium">
                        {provider.name.slice(0, 2)}
                      </span>
                    )}
                    {model?.providerID === provider.id ? (
                      <span
                        aria-hidden
                        className="absolute end-1 top-1 size-1.5 rounded-full bg-primary"
                      />
                    ) : null}
                  </button>
                );
              })}
            </div>
          ) : null}
          <ModelSelectorList className="max-h-none min-w-0 flex-1 overflow-y-auto">
            <ModelSelectorEmpty />
            {tiers.length > 0 ? (
              <ModelSelectorGroup heading={active?.name}>
                {tiers.map((entry) => (
                  <ModelSelectorItem key={entry.id} model={entry} />
                ))}
              </ModelSelectorGroup>
            ) : null}
            {more.length > 0 ? (
              <>
                <button
                  type="button"
                  aria-expanded={moreOpen}
                  onClick={() => setMoreToggled(!moreOpen)}
                  className="mx-1 mb-1 flex w-[calc(100%-0.5rem)] items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ChevronRightIcon
                    aria-hidden
                    className={cn(
                      "size-3.5 transition-transform motion-reduce:transition-none",
                      moreOpen && "rotate-90",
                    )}
                  />
                  More models ({more.length})
                </button>
                {moreOpen ? (
                  <ModelSelectorGroup>
                    {more.map((entry) => (
                      <ModelSelectorItem key={entry.id} model={entry} />
                    ))}
                  </ModelSelectorGroup>
                ) : null}
              </>
            ) : null}
          </ModelSelectorList>
        </div>
        {browsingOther ? (
          browsedEfforts.length > 0 ? (
            <ModelSelectorEffort
              efforts={[
                { id: "", name: "Default" },
                ...browsedEfforts.filter(({ id }) => id !== ""),
              ]}
              effort={pendingEffort}
              onEffortChange={setPendingEffort}
            />
          ) : null
        ) : (
          <ModelSelectorEffort />
        )}
      </ModelSelectorContent>
    </ModelSelectorRoot>
  );
}
