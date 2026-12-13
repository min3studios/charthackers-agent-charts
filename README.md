<p align="center">
  <img src="app/src/assets/charthackers-logo.png" alt="ChartHackers" width="160">
</p>

<h1 align="center">ChartHackers Agent Charts</h1>

<p align="center">
  <b>Stop guessing. Start trading with an edge — with your AI agents on the chart.</b><br>
  The first agentic trading tool for the <a href="https://charthackers.com/">ChartHackers</a> community.
</p>

---

ChartHackers Agent Charts is a ChartHackers-branded build of
[OpenChart](https://github.com/longsurf-ai/openchart): a desktop charting workspace
where your own AI agents (Claude, ChatGPT/Codex, Gemini) research markets, build
indicators, and set up alerts using the subscriptions you already have.

It's built for vibecoders who are moving toward agentic trading: describe what
you want in plain language, and let your agent write the indicator, wire the
alert, and explain the move.

## What's in this baseline

- **ChartHackers look and feel** — dark terminal palette, hacker-green
  `#39dc29` accents, DM Sans / Space Mono / Barlow Condensed type, CH monogram
  and cap logo. Dark theme by default.
- **Bring-your-own-agent connectors (unchanged from upstream)** — connect your
  Claude or ChatGPT/Codex subscription, or Gemini, from Settings → Providers.
- **Everything else from OpenChart** — charts and multi-chart grids, Tea
  indicators, drawing alerts, agent-powered "explain this move", and
  TradingView / Yahoo Finance / Binance / local data sources.

## Coming next

- ChartHackers agent skills (setups, playbooks, journaling)
- ChartHackers indicators shipped as built-in Tea studies
- Community workflows and onboarding tailored to ChartHackers members

## Run from source

Requires [Node.js 24](https://nodejs.org/en/download), npm 11.11+,
[Bun 1.4.2 or newer](https://bun.sh/docs/installation) and
[Just](https://just.systems/man/en/). `just install` refuses older Bun releases:
they install Tea with a duplicate Arrow library, which breaks indicators and alerts
with "Tea metadata could not be encoded".

```sh
just install --frozen-lockfile
just desktop
```

See the [development guide](docs/development.md) for builds and packaging, and
[app/DESIGN.md](app/DESIGN.md) for the ChartHackers design rules.

## Contributing

Branches, commit messages, pull requests and merging follow
[CONTRIBUTING.md](CONTRIBUTING.md). `main` is protected and every change lands
through a reviewed pull request with passing CI.

## Tracking upstream

This repository keeps OpenChart's history; ChartHackers work lives on `main`.
To pull in upstream improvements:

```sh
git remote add upstream https://github.com/longsurf-ai/openchart.git  # once
git fetch upstream
git merge upstream/main   # resolve conflicts, then `just check`
```

Brand changes are intentionally concentrated in a few files (`app/src/styles/*`,
`app/src/components/ui/brand/charthackers-mark.tsx`, the sidebar header, and the
empty-chat hero) to keep upstream merges easy.

## Credits & license

Built on [OpenChart](https://github.com/longsurf-ai/openchart) by Longsurf, Inc.,
used under the [MIT License](LICENSE). The original upstream README is kept at
[docs/UPSTREAM-README.md](docs/UPSTREAM-README.md). Brand fonts are bundled under
the SIL Open Font License (see `app/src/styles/fonts/*/OFL.txt`).
ChartHackers name and logo belong to ChartHackers.
