import { Check, ShieldAlert, X } from "lucide-react";
import type { Approval } from "../../../server/types.ts";
import { Button } from "@/components/ui/button";
import { useWaggle } from "@/lib/store";
import { cn } from "@/lib/utils";

// A risky action waiting for a human. Approve or deny here, from the keyboard (A / D), or in the command bar.
export function ApprovalCard({ approval, compact = false, label }: { approval: Approval; compact?: boolean; label?: string }) {
  const send = useWaggle((s) => s.send);
  const connected = useWaggle((s) => s.connected);
  // Compact: one line, so the buttons stay visible in a small live card.
  if (compact) {
    return (
      <div className="flex items-center gap-2 rounded-xl border-2 border-ink bg-honey px-2.5 py-1.5 text-ink shadow-hard-sm" title={approval.summary}>
        <ShieldAlert className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-[12.5px]">{approval.summary}</span>
        <Button size="xs" disabled={!connected} onClick={() => send({ type: "approval", id: approval.id, decision: "approve" })}>
          <Check data-icon="inline-start" /> Approve
        </Button>
        <Button size="xs" variant="outline" className="bg-paper" disabled={!connected} onClick={() => send({ type: "approval", id: approval.id, decision: "deny" })}>
          Deny
        </Button>
      </div>
    );
  }
  return (
    <div className={cn("flex flex-col gap-2.5 rounded-2xl border-2 border-ink bg-honey text-ink shadow-hard", compact ? "p-2.5" : "p-3.5")}>
      <p className="flex items-start gap-2 text-[13px] leading-snug">
        <ShieldAlert className="mt-0.5 size-4 shrink-0" />
        <span>
          <span className="font-semibold">{label ?? `Agent ${approval.agentId}`} wants to:</span> {approval.summary}
        </span>
      </p>
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={!connected} onClick={() => send({ type: "approval", id: approval.id, decision: "approve" })}>
          <Check data-icon="inline-start" /> Approve
        </Button>
        <Button size="sm" variant="outline" className="bg-paper" disabled={!connected} onClick={() => send({ type: "approval", id: approval.id, decision: "deny" })}>
          <X data-icon="inline-start" /> Deny
        </Button>
        {!compact && <span className="ml-auto text-xs font-medium text-ink/70">press A / D</span>}
      </div>
    </div>
  );
}
