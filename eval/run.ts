// Eval runner. Usage: pnpm exec tsx eval/run.ts --agent finder|scout|inspector [--limit N]
// Modes: LLM_MODE=replay (default; mostly synthetic fallback) | live. Writes eval/reports/{date}-{agent}.{md,json}.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { makeSmokeMedia, realFinder, realInspector, realScout, totals } from './lib/agents';
import { parseCsv } from './lib/csv';
import { categoryToSlug, scoreFinder, scoreReels, toCode, type FinderRow, type ReelRow } from './lib/metrics';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const agent = opt('agent');
const limit = opt('limit') ? Number(opt('limit')) : Infinity;
if (!agent || !['finder', 'scout', 'inspector'].includes(agent)) {
  console.error('usage: tsx eval/run.ts --agent finder|scout|inspector [--limit N]');
  process.exit(2);
}
const mode = process.env.LLM_MODE ?? 'replay';
const adapter = 'real';
const smoke = args.includes('--smoke'); // replay harness check: template rows + synthetic media, NOT labelled data

type GT = { hotelId: string; name: string; city: string | null; country: string | null; handle: string | null; accountType: string; verdict: string | null };
const pct = (r: { n: number; total: number; pct: number | null }) => `${r.pct === null ? "n/a" : r.pct + "%"} (${r.n}/${r.total})`;
let result: unknown, md: string[];

if (agent === 'finder') {
  const gt: GT[] = JSON.parse(readFileSync(join(root, 'eval/hotels.ground-truth.json'), 'utf8')).slice(0, limit);
  const rows: FinderRow[] = [];
  for (const h of gt) {
    const out = await realFinder({ hotelName: h.name, city: h.city, country: h.country, igHint: null, candidates: [] }, {});
    rows.push({ hotelId: h.hotelId, expHandle: h.handle, expType: h.accountType, expVerdict: h.verdict, gotHandle: out.handle, gotType: out.accountType });
  }
  // verdict needs the Scout stage; not scored from Finder alone (gotVerdict undefined)
  const s = scoreFinder(rows);
  result = { agent, mode, adapter, smoke, llm: totals, n: rows.length, ...s, rows };
  md = [
    `- Handle accuracy (excl. chain-only): ${pct(s.handle)}`,
    `- Chain-only hotels: ${s.chainOnly.count}, handle matched ${s.chainOnly.handleMatched}`,
    `- accountType accuracy: ${pct(s.accountType)}`,
    `- Verdict accuracy (go/skip, excl. null): ${pct(s.verdict)}${s.verdict.total ? '' : ' (needs Scout stage; not run in finder eval)'}`,
  ];
} else {
  const labels = parseCsv(readFileSync(join(root, 'eval/reels.labels.csv'), 'utf8'));
  let usable = labels.filter((r) => r.reelCode && !r.notes?.includes('TODO'));
  const smokeDir = smoke ? mkdtempSync(join(tmpdir(), 'hsa-eval-smoke-')) : null;
  if (smoke) usable = labels.filter((r) => r.notes?.includes('TODO')).map((r, i) => ({ ...r, reelCode: `smoke${i}`, hotelId: 'SMOKE' }));
  const rows: ReelRow[] = [];
  let noMedia = 0;
  for (const l of usable.slice(0, limit)) {
    const media = smokeDir ? join(smokeDir, `${l.reelCode}.mp4`) : join(root, 'eval/media', `${l.reelCode}.mp4`);
    if (smokeDir) await makeSmokeMedia(media);
    if (!existsSync(media)) { noMedia++; continue; }
    const expCat = categoryToSlug(l.expectedCategory);
    const exp = {
      reelCode: l.reelCode, expKeep: l.expectedKeep.toLowerCase() === 'true',
      expCodes: l.rejectReasons ? l.rejectReasons.split(';').map((x) => toCode(x.trim())) : [],
      expCat,
    };
    if (agent === 'scout') {
      const out = await realScout({ reelCode: l.reelCode, hotelName: l.hotelId }, { media });
      rows.push({ ...exp, gotKeep: out.category !== null, gotCodes: out.rejectReasons, gotCat: out.category });
    } else {
      const out = await realInspector({ reelCode: l.reelCode, hotelId: l.hotelId, category: expCat }, { media });
      rows.push({ ...exp, gotKeep: out.keep, gotCodes: out.issues as string[], gotCat: out.category });
    }
  }
  const s = scoreReels(rows);
  result = { agent, mode, adapter, smoke, llm: totals, labelled: usable.length, templateRowsSkipped: labels.length - usable.length, missingMedia: noMedia, scored: rows.length, ...s };
  md = [
    `- Labelled rows: ${usable.length} (TODO template rows skipped: ${labels.length - usable.length}); missing media in eval/media/: ${noMedia}; scored: ${rows.length}`,
    `- Keep/reject accuracy: ${pct(s.keepAccuracy)}`,
    `- Category accuracy (keeps): ${pct(s.categoryAccuracy)}`,
    '', '| code | support | precision | recall |', '|---|---|---|---|',
    ...s.perCode.map((c) => `| ${c.code} | ${c.support} | ${c.precision ?? 'n/a'} | ${c.recall ?? 'n/a'} |`),
  ];
}

const date = new Date().toISOString().slice(0, 10);
const dir = join(root, 'eval/reports');
mkdirSync(dir, { recursive: true });
const base = join(dir, `${date}-${agent}${smoke ? '-smoke' : ''}`);
const notQuality = mode !== 'live' || smoke || totals.sources.live === undefined;
const report = [
  `# Eval ${agent} ${date}`, '',
  `Mode: LLM_MODE=${mode}, adapter: real agents (apps/worker/src/agents)${smoke ? ', SMOKE (template rows, synthetic testsrc2 media)' : ''}`,
  `LLM calls: ${totals.calls}, cost $${totals.costUsd.toFixed(4)}, sources: ${JSON.stringify(totals.sources)}`,
  ...(notQuality ? ['', "> **NOT A QUALITY MEASUREMENT.** Replay/synthetic outputs only prove the harness runs against real agent code. Real numbers need LLM_MODE=live + ANTHROPIC_API_KEY (+ Mo's labels for Scout/Inspector)."] : []),
  '', ...md, ''].join('\n');
writeFileSync(`${base}.md`, report);
writeFileSync(`${base}.json`, JSON.stringify(result, null, 2) + '\n');
console.log(report);
console.log(`wrote ${base}.{md,json}`);
