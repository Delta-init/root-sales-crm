"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { ACTION_LABEL, when, type AuditEvent } from "./api";

const show = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Each entry, with its before and after opened on a click. */
export function AuditList({ items, compact = false }: { items: AuditEvent[]; compact?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <ul className="divide-y">
      {items.map((a) => {
        const fields = Array.from(new Set(Object.keys(a.before ?? {}).concat(Object.keys(a.after ?? {}))));
        const expandable = fields.length > 0 || !!a.reason;
        const isOpen = open === a._id;
        return (
          <li key={a._id} className="py-2.5 text-sm">
            <button
              type="button"
              disabled={!expandable}
              onClick={() => setOpen(isOpen ? null : a._id)}
              aria-expanded={expandable ? isOpen : undefined}
              className="flex w-full items-start gap-2 text-left disabled:cursor-default"
            >
              <ChevronRight className={cn("mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-90", !expandable && "opacity-0")} />
              <span className="min-w-0 flex-1">
                <span className="font-medium">{ACTION_LABEL[a.action] ?? a.action}</span>
                {!compact && a.entityName && <span className="text-muted-foreground"> · {a.entityName}</span>}
                <span className="block text-xs text-muted-foreground">
                  {when(a.at)} · {a.actorLabel === "system" ? "HRMS sync" : a.actorLabel}
                </span>
              </span>
            </button>
            {isOpen && (
              <div className="ml-6 mt-2 space-y-2">
                {a.reason && <p className="text-xs text-muted-foreground">Reason: {a.reason}</p>}
                {fields.length > 0 && (
                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b text-left text-muted-foreground">
                          <th className="px-3 py-1.5 font-normal">Field</th>
                          <th className="px-3 py-1.5 font-normal">Before</th>
                          <th className="px-3 py-1.5 font-normal">After</th>
                        </tr>
                      </thead>
                      <tbody className="font-mono">
                        {fields.map((f) => (
                          <tr key={f} className="border-b last:border-0">
                            <td className="px-3 py-1.5 font-sans text-muted-foreground">{f}</td>
                            <td className="px-3 py-1.5 text-destructive">{show(a.before?.[f])}</td>
                            <td className="px-3 py-1.5 text-emerald-600 dark:text-emerald-400">{show(a.after?.[f])}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <p className="text-[11px] text-muted-foreground/70">Run {a.correlationId || "—"}</p>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
