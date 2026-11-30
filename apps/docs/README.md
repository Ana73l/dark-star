# Documentation site

The Astro Starlight site serves the Guide, API Reference, and Architecture from the same GitHub Pages deployment.

## Run locally

Install the workspace dependencies with pnpm and use Node.js 24.

```sh
pnpm docs:dev
```

Run `pnpm docs:build` to generate the static site in `apps/docs/dist`. Run `pnpm docs:preview` to view that build locally. Open the URL printed by Astro, including the `/dark-star/` path.

## Edit content

- Edit the guide sources in each package's `docs/` directory. Register new guide files in `package-docs.mjs` and place them by topic in `astro.config.mjs`. The dev server reloads when an imported guide changes.
- Keep package landing pages in their respective `README.md` files for npm and GitHub. The documentation site builds its guides from `docs/`.
- Wrap paired examples in `<!-- language-tabs -->` and `<!-- /language-tabs -->`. Use `#### JavaScript` and `#### TypeScript` between the markers. Starlight renders those sections as synchronized tabs.
- Use tabs in examples and put each chained call on its own line. Keep system options such as `.parallel()` and `.after()` in the declaration chain. For a chained `system()` call with a block callback, put its arguments on separate lines.
- Run `pnpm --filter @dark-star/docs check:examples` to check example formatting. The docs build runs this check too.
- Edit the TSDoc comments on public exports to update the API reference. Starlight runs TypeDoc at startup and during builds. Generated pages are ignored by Git.
- Use the published documentation URL when linking to an API entry from package Markdown. The site rewrites these URLs to local links during generation so they work in previews too.
- Edit design notes under `src/content/docs/architecture/` and add new pages to the Architecture sidebar in `astro.config.mjs`.

## Deploy

Set the repository’s GitHub Pages source to **GitHub Actions**. Documentation changes pushed to `master` trigger the Documentation workflow. The same workflow can run manually from the Actions tab.
