# ADR-001: Instagram access

Status: Accepted (2026-12-06)

**Context.** The pipeline must list hotel reels and download them. Scraping with bot accounts gets rate limited or banned; paid providers cost money and are still a grey area.

**Decision.** Use Mo's own Instagram account via the session already logged in to Chrome on Mo's Mac.
- A native **IG runner** process on the Mac claims `runner=local` jobs (`list_reels`, `download_reel`). It never runs in Docker or the cloud.
- Listing: `instaloader` CLI. Download: `yt-dlp` CLI. Both use `--cookies-from-browser chrome`; no credentials in repo or env.
- Pace: random 3 to 6 s between requests, daily budget `IG_DAILY_BUDGET` (300).
- Circuit breaker: challenge, login prompt or HTTP 429 -> pause all local jobs 3 h (`not_before`), runner status `paused`.
- Code depends only on the `InstagramSource` interface; `fixture` implementation for dev/tests.

**Consequences.** No Playwright scraping, no Apify. Throughput capped at about 10 hotels/hour. The Mac must be awake while sourcing. Accepted risk: temporary blocks on Mo's account. Fallback: Graph API Business Discovery (backlog).
