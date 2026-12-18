// Adapters from the eval harness to the REAL runtime agents in apps/worker/src/agents (P3.3a).
// LLM_MODE=replay: fixtures/llm hit, else the agent's synthetic fallback (harness check only, NOT a quality measurement).
// LLM_MODE=live: real Claude calls (needs ANTHROPIC_API_KEY).
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FinderInput, FinderOutput, InspectorOutput } from '../../packages/shared/src/schemas/agents';
import { createLogger } from '../../packages/shared/src/logger';
import { runFinder } from '../../apps/worker/src/agents/finder';
import { runInspector, INSPECT_COLS, INSPECT_PCTS, INSPECT_TILE_WIDTH } from '../../apps/worker/src/agents/inspector';
import { runScout } from '../../apps/worker/src/agents/scout';
import { ffmpeg, probe, sampleFrames } from '../../apps/worker/src/media';

export type AgentFn<I, O> = (input: I, ctx: { media?: string }) => Promise<O>;
export type FinderFn = AgentFn<FinderInput, FinderOutput>;
export type InspectorFn = AgentFn<{ reelCode: string; hotelId: string; category: string | null }, InspectorOutput>;
export type ScoutFn = AgentFn<{ reelCode: string; hotelName: string }, { category: string | null; rejectReasons: string[] }>;

export interface Totals { calls: number; costUsd: number; sources: Record<string, number> }
export const totals: Totals = { calls: 0, costUsd: 0, sources: {} };

process.env.LOG_LEVEL ??= 'error'; // keep eval output readable; LOG_LEVEL=info shows llm_call lines
const log = createLogger('eval');
const llmCtx = { log, emit: async () => {} };
const count = (r: { costUsd: number; source: string }) => {
  totals.calls++; totals.costUsd += r.costUsd; totals.sources[r.source] = (totals.sources[r.source] ?? 0) + 1;
};

export const realFinder: FinderFn = async (input) => {
  const r = await runFinder(input, llmCtx);
  count(r);
  return r.output;
};

export const realInspector: InspectorFn = async (input, { media }) => {
  if (!media) throw new Error('inspector needs media');
  const fs = await sampleFrames(media, INSPECT_PCTS, INSPECT_TILE_WIDTH, { cols: INSPECT_COLS, log });
  const category = (input.category ?? 'Views') as never;
  const r = await runInspector({ category, durationS: fs.durationS, width: fs.width, height: fs.height, frameTimesS: fs.timesS }, fs.sheet, llmCtx);
  count(r);
  return r.output;
};

/** Scout on a single reel: one cover frame (30% into the media) as a 1-tile grid. */
export const realScout: ScoutFn = async (input, { media }) => {
  const dir = await mkdtemp(join(tmpdir(), 'hsa-eval-'));
  try {
    const cover = join(dir, 'cover.jpg');
    const p = await probe(media!);
    await ffmpeg(['-y', '-ss', String(p.durationS * 0.3), '-i', media!, '-frames:v', '1', cover], { log });
    const r = await runScout({ hotelName: input.hotelName, city: null, handle: 'eval', accountType: 'hotel', reels: [{ code: input.reelCode, caption: null, durationS: p.durationS, coverPath: cover }] }, llmCtx);
    totals.calls++; totals.costUsd += r.costUsd; totals.sources['scout(source n/a)'] = (totals.sources['scout(source n/a)'] ?? 0) + 1;
    const s = r.reels[0];
    return { category: s?.category ?? null, rejectReasons: (s?.rejectReasons as string[]) ?? [] };
  } finally { await rm(dir, { recursive: true, force: true }); }
};

/** Smoke media: a synthetic 9:16 test clip (replay harness check only). */
export async function makeSmokeMedia(path: string): Promise<void> {
  await ffmpeg(['-y', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=30:duration=8', '-pix_fmt', 'yuv420p', path], { log });
}
