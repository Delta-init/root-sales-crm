"use client";

import { ListChecks } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { callLength } from "@/lib/calls";
import { CLIENT_KIND, pocketWhen, type PocketRow } from "@/lib/pocket";

/*
 * One Pocket recording as a row (2026-12-07) — on the Pocket recordings page and on a person's card on their
 * Salesperson / CSE page, where who made it goes without saying. Clicking it opens the recording.
 */
export function RecordingLine({ r, onOpen, showMaker = true }: { r: PocketRow; onOpen: () => void; showMaker?: boolean }) {
  const failed = r.state === "fetch_failed";
  return (
    <tr className="cursor-pointer border-b border-border/20 align-top transition-colors last:border-0 hover:bg-muted/40" onClick={onOpen}
      tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); } }}>
      <td className="whitespace-nowrap py-2 pr-3 tabular-nums">{pocketWhen(r.recordingAt, false)}</td>
      <td className="py-2 pr-3">
        <div className="font-medium">{r.title}</div>
        {failed ? <Badge variant="warning" className="mt-0.5 py-0 text-[11px]">Couldn&apos;t fetch — Root asks again</Badge>
          : r.bullets[0] ? <div className="line-clamp-1 text-xs text-muted-foreground">{r.bullets[0]}</div> : null}
      </td>
      {showMaker && (
        <td className="py-2 pr-3">
          <div>{failed && !r.recorder.email ? <span className="text-muted-foreground/60">—</span> : r.recorder.name}</div>
          {r.recorder.portalName ? <div className="text-xs text-muted-foreground">{r.recorder.portalName}</div>
            : r.recorder.email ? <div className="text-xs text-amber-500">Nobody Root knows</div> : null}
        </td>
      )}
      <td className="py-2 pr-3">
        {r.client ? (
          <>
            <div>{r.client.name}</div>
            <div className="text-xs text-muted-foreground">{CLIENT_KIND[r.client.kind]}{r.client.portalName ? ` · ${r.client.portalName}` : ""}{r.client.by === "hand" ? " · by hand" : ""}</div>
          </>
        ) : r.candidates > 0 ? <Badge variant="warning" className="py-0 text-[11px]">{r.candidates} possible — pick one</Badge>
          : <span className="text-muted-foreground/60">—</span>}
      </td>
      <td className="whitespace-nowrap py-2 pr-3 text-right tabular-nums">{r.durationSec ? callLength(r.durationSec) : "—"}</td>
      <td className="whitespace-nowrap py-2 text-right tabular-nums">
        {r.actionItems ? <span className="inline-flex items-center gap-1"><ListChecks className="h-3.5 w-3.5 text-muted-foreground" />{r.openActionItems} / {r.actionItems}</span> : <span className="text-muted-foreground/60">—</span>}
      </td>
    </tr>
  );
}
