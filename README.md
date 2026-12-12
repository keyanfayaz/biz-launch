# Local Business Intel

A local web app that builds a database of real local businesses and profiles each one with tags and metadata, using Tavily for web research and Claude for analysis. It then compares your business with others nearby, in three kinds of analysis:

- **Competitors:** who you compete with nearby, where they beat you, and where you beat them.
- **Industry:** how you compare with local peers in your industry, plus recent industry news.
- **Shared opportunities:** businesses that share your customers but sell something different, for co-marketing, bundles and referrals.

Every analysis can be limited by **radius** (0.5–25 mi) and **annual revenue** (for example, under $10M). Revenue is shown as *reported* when a public source gives a figure, and as *est.* (a band with a confidence level and rationale) otherwise.

## How it works

| Step | Source | Cost |
|---|---|---|
| Map an area | [Overture Maps](https://overturemaps.org) Places (via DuckDB) and OpenStreetMap (Overpass) | free |
| Link Google places | Google Places API (New): only place IDs are stored; coordinates are cached for 30 days; ratings are fetched live | ~1–3 calls per scan |
| Find what the maps miss | Tavily search (last 3 years) → Claude Sonnet 5.5 extracts businesses → located by OSM geocoding or Google. Places only Google knows get their name and website from a web search | ~2 credits per category, +1 per Google-only place (max 5) |
| Deep profile | Tavily map + extract on the business's own site, plus searches for mentions and revenue → Claude Sonnet 5.5 writes the profile, tags and revenue. Evidence under 24 hours old is reused, and evidence ids stay stable so citations keep working | ~5 credits and ~$0.02–0.05 per business |
| Insights | Claude Opus 5.5 over the profiles and evidence; every insight must cite stored evidence or it is dropped | ~$0.10–0.30 per analysis |

Records from different sources are merged by entity resolution, which matches on distance plus name similarity, website domain, phone, and rare shared name words. A merge pass then folds together duplicates left behind by earlier runs. Fields the owner confirmed are never overwritten by a dataset.

Monthly caps for Tavily credits, Claude dollars and Google calls are enforced before each call (see `.env.example`). The dashboard shows usage against them.

## Run it

Requires Node 22+ (this machine uses `~/.local/node`).

```bash
cp .env.example .env    # then fill in the keys
npm install
npm run db:migrate
npm run dev             # Next.js on http://localhost:3000 plus the background worker
```

The worker doesn't reload when code changes; restart `npm run dev` after editing it, or run `npm run web` and `npm run worker:watch` separately. Paid jobs (profiles, analyses, web discovery) run once. If the worker stops mid-job, the job is marked as interrupted rather than re-run, so nothing is paid for twice. Analyses profile 8 businesses by default.

1. **My business:** search for your business, confirm it and pick a radius. The app maps the area and builds your profile (about a minute).
2. **Explore:** browse the businesses on the map with filters, deep-enrich the ones you care about, or use **Find more on the web**.
3. **New analysis:** pick a type, radius, revenue cap and how many businesses to profile, then read the insights and their sources.

## Checks

```bash
npm run typecheck
npm run lint
npm test
```

Live smoke scripts. They spend real credits, within the caps:

```bash
npm run smoke:discover -- --lat=30.2557 --lng=-97.7625 --radius=1500
npm run smoke:enrich -- --name="Medici Roasting%"
npm run smoke:insights -- --type=opportunity
npx tsx --env-file=.env scripts/usage-report.ts
```

## Data and terms

- Overture Maps data is CDLA-Permissive-2.0; OpenStreetMap data is © OpenStreetMap contributors, ODbL. Both are credited in the page footer.
- Google content follows the Places API terms. Only `place_id` is kept indefinitely, and coordinates for at most 30 days (the worker refreshes or replaces them). Ratings are shown live on a Google map, never stored.
- The app does not scrape review sites. Web content comes from Tavily search and extract and is stored as evidence that each claim links back to.
