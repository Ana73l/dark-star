# Documentation site

The Starlight site publishes the Guide, playable Examples, Plugins, supporting libraries, API Reference and Architecture on GitHub Pages.

## Run locally

Use the dev server to review edits as they are made. Install workspace dependencies with pnpm and run the server on Node.js 24.

```sh
pnpm docs:dev
```

To check the published layout locally, run `pnpm docs:build` to generate the static site in `apps/docs/dist`, then run `pnpm docs:preview`. Open the URL printed by Astro, including the `/dark-star/` path.

## Publish a playable example

1. Put the example in `examples/ecs/<slug>/` and give its package a `build` script. Use Vite's `base: './'` so modules, models and workers resolve relative to the demo. The build should produce `dist/index.html` with one module entry.
2. Add the title, slug, description and thumbnail alt text to [demos.mjs](demos.mjs). An optional stress-test link can launch a second mode of the same bundle.
3. Save a 16:9 screenshot at `apps/docs/public/examples/<slug>.jpg`. The gallery derives the play URL and GitHub source folder from the slug.

`pnpm docs:build` builds the listed examples and their workspace dependencies. It stages the production files in the generated `apps/docs/public/demos/` directory, which Astro copies into the Pages artifact. Keep hand-authored files outside this directory. `pnpm docs:dev` reuses existing example builds at startup. After changing a game, rebuild it and restart the docs server.

Each demo runs in its own tab. On GitHub Pages, the [service worker](demo-support/isolation-worker.js) adds cross-origin isolation headers to demo pages and their workers. The first launch may reload once before the game starts. If registration is unavailable, the ECS falls back to one thread. Keep assets on the same origin or serve them with compatible cross-origin headers.

## Edit content

A guide change belongs with the package it teaches, while an API reference change belongs with the public declaration it describes. The site generates both sections from those sources so the local package and published site use the same material.

- Edit the guide sources in each package's `docs/` directory. Register new guide files in `package-docs.mjs` and place them by topic in `astro.config.mjs`. The dev server reloads when an imported guide changes.
- Keep package landing pages in their respective `README.md` files for npm and GitHub. The documentation site builds its guides from `docs/`.
- Wrap paired examples in `<!-- language-tabs -->` and `<!-- /language-tabs -->`, using `#### JavaScript` and `#### TypeScript` for the two panels. Place code fences directly in each panel, with any filename labels above their fences. The shared tab style gives each snippet the full panel width, a copy button, and horizontal scrolling for long lines.
- Use tabs in examples and put each chained call on its own line. Keep system options such as `.parallel()` and `.after()` in the declaration chain. Keep a system's parameter list and callback signature on the same line when the opening line fits within 80 columns.
- Run `pnpm --filter @dark-star/docs check:examples` to check example formatting. The docs build runs this check too.
- Edit the TSDoc comments on public exports to update the API reference. Starlight runs TypeDoc at startup and during builds. Generated pages are ignored by Git.
- Use the published documentation URL when linking to an API entry from package Markdown. The site rewrites these URLs to local links during generation so they work in previews too.
- Edit design notes under `src/content/docs/architecture/` and add new pages to the Architecture sidebar in `astro.config.mjs`.

## Deploy

Documentation changes pushed to `master` trigger the Documentation workflow. Set the repository's GitHub Pages source to **GitHub Actions** so that workflow can publish the static site. To rebuild on demand, run the workflow from the Actions tab.
