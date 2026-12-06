import type { JobHandler } from "@hsa/shared/jobs";
import type { JobType } from "@hsa/shared/schemas";
import { handleExportHotel } from "./export_hotel";
import { handleFindAccount } from "./find_account";
import { handleInspectAndCut } from "./inspect_and_cut";
import { handleReviseClip } from "./revise_clip";
import { handleScoutReels } from "./scout_reels";

/** Cloud worker handlers (list_reels / download_reel run on the local IG runner). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const cloudHandlers: Partial<Record<JobType, JobHandler<any>>> = {
  find_account: handleFindAccount,
  scout_reels: handleScoutReels,
  inspect_and_cut: handleInspectAndCut,
  revise_clip: handleReviseClip,
  export_hotel: handleExportHotel,
};
