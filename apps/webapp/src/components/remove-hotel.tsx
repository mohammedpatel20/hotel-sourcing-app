// "Remove hotel": confirm, drop its raw reels on this computer, delete it (reels, clips, jobs go with it).
import { useState } from "react";
import { removeHotel } from "../lib/data";
import { useToast } from "./toast";
import { Button } from "./ui";

export function RemoveHotel({ hotel, onRemoved, className, compact }: { hotel: { id: string; name: string; portal_id: string }; onRemoved: () => void; className?: string; compact?: boolean }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function go() {
    if (!window.confirm(`Remove ${hotel.name} (${hotel.portal_id})?\n\nIts reels, clips and review results are deleted from the app. This cannot be undone. Clips already copied to your folder stay there.`)) return;
    setBusy(true);
    try {
      await removeHotel(hotel.id);
      toast.success(`Removed ${hotel.name}`);
      onRemoved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not remove the hotel");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button
      variant="ghost"
      size={compact ? "sm" : "default"}
      data-testid="remove-hotel"
      disabled={busy}
      className={`text-rose-700 hover:bg-rose-50 ${className ?? ""}`}
      onClick={(e) => { e.stopPropagation(); void go(); }}
    >
      {busy ? "Removing…" : "Remove"}
    </Button>
  );
}
