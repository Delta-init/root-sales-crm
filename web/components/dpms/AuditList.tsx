"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { ACTION_LABEL, FIELD_LABEL, showValue, when, type AuditChange, type AuditEvent } from "./api";

/** The changes as the API words them, or worked out here from an API from before it did. */
const changesOf = (a: AuditEvent): AuditChange[] =>
  a.changes ??
  Array.from(new Set(Object.keys(a.before ?? {}).concat(Object.keys(a.after ?? {})))).map((f) => ({
    field: f, before: a.before?.[f] ?? null, after: a.after?.[f] ?? null,
  }));

/** Each entry, with its before and after opened on a click. */
export function AuditList({ items, compact = false }: { items: AuditEvent[]; compact?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <ul className="divide-y">
      {items.map((a) => {
        const changes = changesOf(a);
        // A record made or a run finished has no "before": its values are shown alone.
        const onlyAfter = changes.every((c) => c.before === null || c.before === undefined);
        const expandable = changes.length > 0 || !!a.reason;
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
                {changes.length > 0 && (
                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b text-left text-muted-foreground">
                          <th className="px-3 py-1.5 font-normal">Field</th>
                          {!onlyAfter && <th className="px-3 py-1.5 font-normal">Before</th>}
                          <th className="px-3 py-1.5 font-normal">{onlyAfter ? "Value" : "After"}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {changes.map((c) => (
                          <tr key={c.field} className="border-b last:border-0">
                            <td className="px-3 py-1.5 text-muted-foreground">{FIELD_LABEL[c.field] ?? c.field}</td>
                            {!onlyAfter && <td className="px-3 py-1.5 text-destructive">{showValue(c.field, c.before)}</td>}
                            <td className={cn("px-3 py-1.5", !onlyAfter && "text-emerald-600 dark:text-emerald-400")}>{showValue(c.field, c.after)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {["role", "grant", "security"].includes(a.entityType) ? null : <p className="text-[11px] text-muted-foreground/70">{a.entityType === "settings_version" ? "Version" : "Sync run reference"} {a.correlationId || "—"}</p>}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
