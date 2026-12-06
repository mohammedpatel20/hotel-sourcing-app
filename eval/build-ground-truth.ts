// Regenerates eval/hotels.ground-truth.json from data/ig_check_batch1.csv + data/hotels_batch1.csv
// Run: pnpm exec tsx eval/build-ground-truth.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseCsv } from './lib/csv';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const num = (s: string) => (s === '' ? null : Number(s));
const handle = (s: string) => (s.trim().replace(/^@/, '').toLowerCase() || null);
const accountType = (s: string) => {
  const t = s.toLowerCase();
  if (t.startsWith('chain')) return 'chain';
  if (t.startsWith('none')) return 'none';
  if (t.startsWith('hotel')) return 'hotel';
  throw new Error(`unknown account_type: ${s}`);
};
const verdict = (s: string) => {
  const t = s.toLowerCase().replace(/\s+/g, '_');
  return ['go', 'skip', 'not_found'].includes(t) ? t : null;
};

const meta = new Map(parseCsv(readFileSync(join(root, 'data/hotels_batch1.csv'), 'utf8')).map((r) => [r.hotel_id, r]));
const ig = parseCsv(readFileSync(join(root, 'data/ig_check_batch1.csv'), 'utf8'));

const out = ig.map((r) => {
  const m = meta.get(r.hotel_id);
  return {
    hotelId: r.hotel_id,
    name: r.hotel_name,
    city: m?.city ?? null,
    country: m?.country ?? null,
    handle: handle(r.ig_handle),
    accountType: accountType(r.account_type),
    verdict: verdict(r.verdict),
    goodReels: num(r.good_reels),
    categoriesCovered: num(r.categories_covered),
    notes: r.notes,
  };
});

writeFileSync(join(root, 'eval/hotels.ground-truth.json'), JSON.stringify(out, null, 2) + '\n');
const tally = (k: 'verdict' | 'accountType') =>
  out.reduce<Record<string, number>>((a, h) => ((a[String(h[k])] = (a[String(h[k])] ?? 0) + 1), a), {});
console.log(`wrote ${out.length} hotels`, { verdict: tally('verdict'), accountType: tally('accountType') });
