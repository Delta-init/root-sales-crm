"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useInfiniteQuery } from "@tanstack/react-query";
import { History, X } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AuditList } from "@/components/dpms/AuditList";
import { EmptyState, PageHeader, QueryState, selectClass } from "@/components/dpms/parts";
import { ACTION_LABEL, dubaiToday, get, type AuditEvent, type Page } from "@/components/dpms/api";

const ENTITIES = [
  ["", "Every record"], ["employee", "Employees"], ["org_unit", "Org units"], ["assignment", "Assignments"], ["history", "HRMS history"], ["sync_run", "Sync runs"], ["settings_version", "Settings versions"],
] as const;

export default function AuditPage() {
  return (
    <Suspense fallback={null}>
      <Audit />
    </Suspense>
  );
}

function Audit() {
  const params = useSearchParams();
  const [action, setAction] = useState("");
  // A link from a settings version opens on settings changes.
  const [entity, setEntity] = useState(() => (ENTITIES.some(([k]) => k === params.get("entity_type")) ? params.get("entity_type")! : ""));
  const [actor, setActor] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const today = dubaiToday();

  const q = useInfiniteQuery({
    queryKey: ["dpms", "audit", action, entity, actor, from, to],
    queryFn: ({ pageParam }) => get<Page<AuditEvent>>("/audit-events", { action, entity_type: entity, actor, from, to, cursor: pageParam || undefined }),
    initialPageParam: "",
    getNextPageParam: (last) => last.cursor ?? undefined,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const filtered = !!(action || entity || actor || from || to);

  return (
    <div className="space-y-6">
      <PageHeader icon={History} title="Audit history" description="Everything that changed in DPMS: who or what changed it, when, and the values before and after. Entries can't be edited or deleted." />

      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Action" className={selectClass} value={action} onChange={(e) => setAction(e.target.value)}>
          <option value="">Every action</option>
          <option value="sync">Sync runs</option>
          <option value="settings">Settings changes</option>
          {Object.entries(ACTION_LABEL).filter(([k]) => !k.startsWith("sync.") && !k.startsWith("settings.")).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select aria-label="Record" className={selectClass} value={entity} onChange={(e) => setEntity(e.target.value)}>
          {ENTITIES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select aria-label="Who" className={selectClass} value={actor} onChange={(e) => setActor(e.target.value)}>
          <option value="">Anyone</option>
          <option value="system">HRMS sync only</option>
        </select>
        <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
          From <input type="date" max={to || today} value={from} onChange={(e) => setFrom(e.target.value)} className={selectClass} />
        </label>
        <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
          To <input type="date" min={from || undefined} max={today} value={to} onChange={(e) => setTo(e.target.value)} className={selectClass} />
        </label>
        {filtered && (
          <Button variant="ghost" size="sm" onClick={() => { setAction(""); setEntity(""); setActor(""); setFrom(""); setTo(""); }}>
            <X className="mr-1 h-3.5 w-3.5" /> Clear
          </Button>
        )}
      </div>

      <QueryState query={q} what="the audit history" retry={() => q.refetch()} />
      {q.data && (items.length === 0 ? (
        <EmptyState title={filtered ? "Nothing matches these filters" : "Nothing recorded yet"}>
          {filtered ? "Clear a filter or widen the dates." : "Entries appear from the first sync on."}
        </EmptyState>
      ) : (
        <Card>
          <CardContent className="py-2">
            <AuditList items={items} />
          </CardContent>
        </Card>
      ))}
      {q.hasNextPage && (
        <div className="flex justify-center">
          <Button variant="outline" size="sm" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
            {q.isFetchingNextPage ? "Loading…" : "Show older"}
          </Button>
        </div>
      )}
    </div>
  );
}
