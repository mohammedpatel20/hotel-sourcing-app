import type { JobType } from "@hsa/shared/schemas";
import type { JobHandler } from "../types";
import { handleDownloadReel } from "./download_reel";
import { handleExportHotel } from "./export_hotel";
import { handleFindAccount } from "./find_account";
import { handleInspectAndCut } from "./inspect_and_cut";
import { handleListReels } from "./list_reels";
import { handleReviseClip } from "./revise_clip";
import { handleScoutReels } from "./scout_reels";

/** All job types run in the browser (brain) + extension (media engine). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const webHandlers: Record<JobType, JobHandler<any>> = {
  find_account: handleFindAccount,
  list_reels: handleListReels,
  scout_reels: handleScoutReels,
  download_reel: handleDownloadReel,
  inspect_and_cut: handleInspectAndCut,
  revise_clip: handleReviseClip,
  export_hotel: handleExportHotel,
};
