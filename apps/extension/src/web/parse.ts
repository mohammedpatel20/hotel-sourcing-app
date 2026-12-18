// Pure helpers for the website lookup (unit-tested).
import { handleFromIgHref } from "../ig/parse";

/** Booking, review, map and social sites: never the hotel's own website. */
const NOT_OFFICIAL = /(^|\.)(booking|expedia|hotels|trivago|tripadvisor|agoda|kayak|momondo|priceline|trip|airbnb|hostelworld|lastminute|ebookers|orbitz|travelocity|hotwire|skyscanner|wikipedia|wikivoyage|facebook|instagram|tiktok|youtube|x|twitter|linkedin|pinterest|yelp|foursquare|google|holidaycheck|zoover|frommers|wanderlog|lonelyplanet|flytap|marriott\.com\/en-us\/hotels\/travel|travelocity)\.[a-z.]+$/i;
const FILLER = new Set(["hotel", "hotels", "the", "by", "and", "a", "an", "at", "in", "of", "de", "la", "le", "resort", "spa", "and"]);
const words = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !FILLER.has(w));

/** Telling words of the hotel name found in the domain or the result title. */
export function siteMatches(url: string, title: string, hotelName: string): number {
  let host: string;
  try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { return 0; }
  const hay = `${host.replace(/[.-]/g, "")} ${title.toLowerCase()}`;
  const w = words(hotelName);
  return w.length ? w.filter((x) => hay.includes(x)).length / w.length : 0;
}

/** Google's hotel box website wins (unless it is a booking site); else the first matching non-booking result. Root page only. */
export function pickWebsite(hotelBox: string | null, results: { href: string; text: string }[], hotelName: string): string | null {
  const official = (u: string) => {
    try {
      const h = new URL(u).hostname;
      return /^https?:$/.test(new URL(u).protocol) && !NOT_OFFICIAL.test(h);
    } catch { return false; }
  };
  const root = (u: string) => { const x = new URL(u); return `${x.protocol}//${x.host}/`; };
  if (hotelBox && official(hotelBox)) return root(hotelBox);
  const hit = results.find((r) => official(r.href) && siteMatches(r.href, r.text, hotelName) >= 0.5);
  return hit ? root(hit.href) : null;
}

/** Distinct Instagram handles from links (posts, reels and the explore page are not accounts). */
export function handlesFromHrefs(hrefs: string[]): string[] {
  const out: string[] = [];
  for (const h of hrefs) {
    const handle = handleFromIgHref(h.replace(/^http:/, "https:"));
    if (handle && !out.some((x) => x.toLowerCase() === handle.toLowerCase())) out.push(handle);
  }
  return out;
}
