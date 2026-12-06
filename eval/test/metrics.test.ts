import { describe, expect, it } from 'vitest';
import { parseCsv } from '../lib/csv';
import { scoreFinder, scoreReels, toCode } from '../lib/metrics';

describe('metrics', () => {
  it('finder excludes chain from handle score', () => {
    const s = scoreFinder([
      { hotelId: 'a', expHandle: 'x', expType: 'hotel', expVerdict: 'go', gotHandle: '@X', gotType: 'hotel', gotVerdict: 'go' },
      { hotelId: 'b', expHandle: 'accor', expType: 'chain', expVerdict: null, gotHandle: null, gotType: 'none' },
    ]);
    expect(s.handle).toEqual({ n: 1, total: 1, pct: 100 });
    expect(s.chainOnly.count).toBe(1);
    expect(s.verdict.total).toBe(1);
  });
  it('maps label slugs to rule codes', () => {
    expect(toCode('stacked')).toBe('split');
    expect(toCode('text')).toBe('text');
    expect(() => toCode('nope')).toThrow();
  });
  it('per-code precision/recall', () => {
    const s = scoreReels([
      { reelCode: '1', expKeep: false, expCodes: ['text'], gotKeep: false, gotCodes: ['text'], expCat: null, gotCat: null },
      { reelCode: '2', expKeep: false, expCodes: ['text'], gotKeep: true, gotCodes: [], expCat: null, gotCat: null },
      { reelCode: '3', expKeep: true, expCodes: [], gotKeep: false, gotCodes: ['text'], expCat: 'Views', gotCat: null },
    ]);
    const t = s.perCode.find((c) => c.code === 'text')!;
    expect([t.precision, t.recall]).toEqual([50, 50]);
  });
  it('parseCsv handles quotes', () => {
    expect(parseCsv('a,b\n"x,1","y""z"\n')).toEqual([{ a: 'x,1', b: 'y"z' }]);
  });
});
