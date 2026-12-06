import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseCsv } from '../lib/csv';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
type H = { hotelId: string; handle: string | null; accountType: string; verdict: string | null };
const gt: H[] = JSON.parse(readFileSync(join(root, 'eval/hotels.ground-truth.json'), 'utf8'));

describe('hotels.ground-truth.json', () => {
  it('has unique hotelIds', () => {
    expect(new Set(gt.map((h) => h.hotelId)).size).toBe(gt.length);
  });
  it('handles are lowercase without @', () => {
    for (const h of gt) if (h.handle !== null) expect(h.handle).toMatch(/^[a-z0-9._]+$/);
  });
  it('enums are valid and consistent', () => {
    for (const h of gt) {
      expect(['hotel', 'chain', 'none']).toContain(h.accountType);
      expect([null, 'go', 'skip', 'not_found']).toContain(h.verdict);
      if (h.accountType === 'none') expect(h.handle).toBeNull();
    }
  });
  it('covers every hotel in hotels_batch1.csv', () => {
    const ids = new Set(gt.map((h) => h.hotelId));
    for (const r of parseCsv(readFileSync(join(root, 'data/hotels_batch1.csv'), 'utf8'))) expect(ids).toContain(r.hotel_id);
  });
});
