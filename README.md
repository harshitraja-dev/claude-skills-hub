# Claude Skills Hub

Search and browse **open-source Claude Agent Skills, Claude Code plugins and plugin marketplaces**, found on GitHub and catalogued every day.

**Live:** https://harshitraja-dev.github.io/claude-skills-hub/

## What it does

- **Finds** every public repo that contains a `SKILL.md`, a `.claude-plugin/plugin.json` or a `.claude-plugin/marketplace.json`, plus repos tagged with topics such as `claude-skills` or `claude-code-plugin`.
- **Reads** each skill's frontmatter (`name`, `description`) and each plugin or marketplace manifest, so entries describe the actual skill and not just the repo.
- **Keeps only open source:** repos with an OSI/SPDX license. Forks and archived repos are skipped.
- **De-duplicates** vendored copies: when the same skill appears in many repos, it is listed once under the most-starred repo.
- **Catalogues** every item into categories using the keyword rules in [`scripts/categories.mjs`](scripts/categories.mjs).
- **Trending** means stars gained over the last 7 days, taken from a daily snapshot in [`data/history.json`](data/history.json). Until a repo has a week of history, the page shows its lifetime average stars per week instead and labels it as such.

The site is static: plain HTML, CSS and JS with no build step and no backend. Search runs in the browser.

## Get your skill listed

You don't need to do anything if your repo is public and has a license. It will be picked up on the next daily crawl. To be safe:

1. Add a `LICENSE` file (MIT, Apache-2.0, …).
2. Give each `SKILL.md` frontmatter with `name` and `description`.
3. Add the `claude-skills` or `claude-code-plugin` topic to your repo.

Wrong category? Open a PR that edits [`scripts/categories.mjs`](scripts/categories.mjs).

## Run locally

```bash
GH_TOKEN=$(gh auth token) node scripts/crawl.mjs   # ~10 min, writes site/data/catalog.json
python -m http.server 4173 -d site                  # open http://localhost:4173
```

Requires Node 18+. Set `MAX_PAGES=1` for a quick partial crawl.

## Deploy

[`.github/workflows/update.yml`](.github/workflows/update.yml) runs daily. It crawls, commits the refreshed data and deploys `site/` to GitHub Pages.

One-time setup:
1. **Settings → Pages → Source: GitHub Actions.**
2. **Settings → Secrets → Actions:** add `GH_SEARCH_TOKEN`, a fine-grained personal access token with read-only access to public repos. GitHub's code-search API needs a user token. The built-in `GITHUB_TOKEN` may return fewer or no code-search results.

## Notes

- GitHub caps each code-search query at 1,000 results, so `SKILL.md` is searched in file-size buckets.
- Skill content is never copied here. Entries link to the source repo.
