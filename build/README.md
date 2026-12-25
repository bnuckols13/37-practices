# Study the Verses — build

`study-the-verses.html`, everything in `verses/` and `learn/`, `sitemap.xml`, `robots.txt`,
`llms.txt` and `feed.xml` are **generated**. Don't hand-edit them; your changes will be
overwritten on the next build. Edit the compendium markdown, `build/template.html`,
`build/site.mjs` or `build/site.json` instead.

Two scripts make up the build, and they always run together, in this order:

```
node build/build.mjs && node build/site.mjs
```

`build.mjs` turns the compendium markdown into `study-the-verses.html` and `build/verses.json`.
`site.mjs` reads `verses.json` and writes everything else (see "The site build" below).

## Weekly loop

1. Deep-fill the next block in `~/Practice/37 Practices Group/` per `COMPENDIUM PROCESS.md`
   (three translations per verse, **Garchen first**).
2. From the repo root:
   ```
   node build/build.mjs && node build/site.mjs
   ```
3. Commit and push. Vercel deploys it in a minute or two.

That's all. On every push to `main`, the GitHub workflow `.github/workflows/search-engines.yml`
waits for the deploy and pings Bing (IndexNow) with the pages that changed. Google re-reads
the sitemap by itself. To ping by hand anyway: `node scripts/indexnow.mjs` (every page whose
content changed since the last ping) or `node scripts/indexnow.mjs verses/12.html`.

That's it. The build syncs the markdown out of the working folder itself — no copying by hand.

## What the build does

- **Syncs** `COMPENDIUM — *.md` and the master catalog into `content/`, renaming to ASCII
  (`compendium-homage-verses-1-7.md`) so filenames never cause CI or URL trouble.
- **Parses** each `## VERSE N — topic` block into a record: root text per translator,
  commentary entries per teacher. The "Across the commentaries" paragraphs are private preparation:
  the sync leaves them out. What readers see there comes from `content/verse-notes.json`, which
  also holds each verse's title, one-line summary and group question, and the rows of the finder on `/verses`.
- **Orders** translations and commentators from `sources.json`, so Garchen leads the root
  text and Garchen Rinpoche leads the commentaries no matter what order the markdown is in.
- **Attaches attribution** from `sources.json`. GR, HHDL, KTGR and KS entries carry no inline
  link in the markdown; the renderer supplies each teacher's name and source URL.
- **Merges** a verse that appears in more than one file. This is the important one: verses
  8–37 currently live in `COMPENDIUM — Verses 8–37 (root text).md` with their three
  translations and no commentaries. When a block gets deep-filled into its own file, the
  build merges the two — richer root text wins, the deep-fill's commentaries and topic win.
  **You never have to edit or prune the root-text file.** The build warns when it merges.
- **Fills gaps** from the scaffold, so any verse not yet brought in still renders with
  working URLs.
- **Renders** one self-contained HTML file with the data inlined. No runtime fetch, no npm
  dependencies, no framework.
- **Writes `build/verses.json`**, the same verse records as plain data, for the site build.

## The site build (`build/site.mjs`)

Configured in `build/site.json`. From `verses.json` and the articles in `content/articles/` it:

- **Writes one page per verse** into `verses/` (`verses/12.html`, `verses/homage.html`, …)
  plus `verses/index.html`, a list of every verse. Vercel serves them without the `.html`
  (`/verses/12`, `/verses`), and every link and canonical address on the site uses that form.
- **Writes the Learn hub** (`learn/index.html`) and one page per article whose `status` is
  `published`.
- **Writes `sitemap.xml`, `robots.txt`, `llms.txt` and `feed.xml`.** The sitemap lists the
  verse pages, the published articles, and each hand-written page in `pages` (in
  `site.json`) that is not marked `noindex`.
- **Writes the `<head>` block of the hand-written pages** (`index.html`, `toolkit.html`,
  `study-the-verses.html`, `flyer.html`, `privacy.html`) between `<!-- seo:begin -->` and
  `<!-- seo:end -->`: the analytics tag, description, canonical address, Open Graph tags,
  icons and structured data. A new hand-written page needs an entry in `pages`.
- **Puts the analytics tag on every page** (`analytics.script` in `site.json`; setup in
  `analytics/README.md`) and **refuses to finish** if any page in the root, `verses/` or
  `learn/` lacks it or carries it twice. `404.html` is the one page that holds its own copy.

## It refuses to build if

- a verse is missing from the block taxonomy, or the homage is absent
- a verse has commentaries but no root text
- **Garchen Rinpoche is not first** in a filled verse's commentaries
- **Garchen is not the leading translation** on any verse that has root text
- any commentary entry resolves to no source URL — an unlinked entry is a bug

It also prints a quote count each run. Those quotes came from web extraction, so spot-check
them against their sources before publishing anything new.

## Changing what gets published

`build/sources.json` → `includeTranslations`. Removing `"mcleod"` from that array and
rebuilding pulls the McLeod translation off the site completely, verse pages included.
Same for `"garchen"`.
This is the lever if a licence question ever needs answering in a hurry.

## Licensing, in short

| Source | Status |
|---|---|
| Pearcey (Lotsawa House) | CC BY-NC 4.0 — publishable with attribution |
| Garchen Institute booklet | No explicit licence stated. Ask GBI before wider reprinting. |
| Ken McLeod (Unfettered Mind) | Freely posted, no explicit licence. Published by Lena's decision. |
| Dilgo Khyentse, purchased books | **Never reproduced.** Further-reading pointer only — the build strips any body text. |
| Summaries and syntheses | Original prose written for this project. Publishable. |

## Config

Source folder defaults to `C:/Users/brian/Practice/37 Practices Group`. If it moves:

```
COMPENDIUM_DIR="/some/other/path" node build/build.mjs
```
