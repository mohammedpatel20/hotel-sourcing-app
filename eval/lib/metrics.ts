import { CATEGORIES, REJECT_CODES } from '../../packages/shared/src/rules';

export const LABEL_SLUG_TO_CODE: Record<string, string> = {
  stacked: 'split', lowquality: 'low_quality', fades: 'transition', wronghotel: 'wrong_hotel',
};
export const toCode = (slug: string): string => {
  const c = LABEL_SLUG_TO_CODE[slug] ?? slug;
  if (!(REJECT_CODES as readonly string[]).includes(c)) throw new Error(`unknown reject slug: ${slug}`);
  return c;
};
export const categoryToSlug = (name: string): string | null => CATEGORIES.find((c) => c.name === name || c.slug === name)?.slug ?? null;

export type Ratio = { n: number; total: number; pct: number | null };
export const ratio = (n: number, total: number): Ratio => ({ n, total, pct: total ? Math.round((1000 * n) / total) / 10 : null });

export type FinderRow = { hotelId: string; expHandle: string | null; expType: string; expVerdict: string | null; gotHandle: string | null; gotType: string; gotVerdict?: string | null };

export function scoreFinder(rows: FinderRow[]) {
  const norm = (h: string | null) => h?.replace(/^@/, '').toLowerCase() ?? null;
  const handleRows = rows.filter((r) => r.expType !== 'chain');
  const chainRows = rows.filter((r) => r.expType === 'chain');
  const verdictRows = rows.filter((r) => r.expVerdict !== null && r.gotVerdict !== undefined);
  return {
    handle: ratio(handleRows.filter((r) => norm(r.gotHandle) === r.expHandle).length, handleRows.length),
    chainOnly: { count: chainRows.length, handleMatched: chainRows.filter((r) => norm(r.gotHandle) === r.expHandle).length },
    accountType: ratio(rows.filter((r) => r.gotType === r.expType).length, rows.length),
    verdict: ratio(verdictRows.filter((r) => r.gotVerdict === r.expVerdict).length, verdictRows.length),
  };
}

export type ReelRow = { reelCode: string; expKeep: boolean; expCodes: string[]; gotKeep: boolean; gotCodes: string[]; expCat: string | null; gotCat: string | null };

export function scoreReels(rows: ReelRow[]) {
  const perCode = REJECT_CODES.map((code) => {
    let tp = 0, fp = 0, fn = 0;
    for (const r of rows) {
      const e = r.expCodes.includes(code), g = r.gotCodes.includes(code);
      if (e && g) tp++; else if (g) fp++; else if (e) fn++;
    }
    return { code, support: tp + fn, tp, fp, fn, precision: tp + fp ? Math.round((1000 * tp) / (tp + fp)) / 10 : null, recall: tp + fn ? Math.round((1000 * tp) / (tp + fn)) / 10 : null };
  });
  const keepRows = rows.filter((r) => r.expKeep);
  return {
    keepAccuracy: ratio(rows.filter((r) => r.expKeep === r.gotKeep).length, rows.length),
    categoryAccuracy: ratio(keepRows.filter((r) => r.gotCat === r.expCat).length, keepRows.length),
    perCode,
  };
}
