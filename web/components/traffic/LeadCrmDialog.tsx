"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Loader2, MessageCircle, NotebookPen, Phone, PhoneIncoming, PhoneOutgoing, History } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/axios";
import { cn } from "@/lib/utils";

/** One traffic lead in its CRM (backend services/trafficLeadDetailService.ts): read only. */
export interface LeadCrmDetail {
  crm: "delta" | "draw" | "remote" | null;
  unreadable?: boolean;
  crmUrl: string;
  lead: { name: string; status: string; assignedTo: string; team: string; source: string; createdAt: string | null } | null;
  whatsapp: { at: string | null; direction: "in" | "out"; body: string; by: string; media: string }[];
  calls: { at: string | null; direction: "in" | "out"; status: string; talkSeconds: number; by: string }[];
  activity: { at: string | null; text: string; by: string }[];
  notes: { at: string | null; text: string; by: string }[];
  traffic: { at: string | null; text: string }[];
}

export const CRM_NAME: Record<string, string> = { delta: "Sales CRM", draw: "Draw", remote: "Remote" };

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Dubai", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";

const length = (s: number) => (s ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s` : "—");

const CALL_RESULT: Record<string, { label: string; tone: string }> = {
  answered: { label: "Answered", tone: "text-emerald-600 dark:text-emerald-400" },
  missed: { label: "Missed", tone: "text-red-600 dark:text-red-400" },
  no_answer: { label: "No answer", tone: "text-red-600 dark:text-red-400" },
};

type Tab = "whatsapp" | "calls" | "activity" | "notes";

export function LeadCrmDialog({ leadId, name, onClose }: { leadId: string | null; name: string; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>("whatsapp");
  const q = useQuery({
    queryKey: ["traffic-lead-crm", leadId],
    queryFn: async () => (await api.get(`/traffic/leads/${leadId}/crm`)).data.data as LeadCrmDetail,
    enabled: !!leadId,
  });
  const d = q.data;

  const tabs: { key: Tab; label: string; icon: typeof Phone; n?: number }[] = [
    { key: "whatsapp", label: "WhatsApp", icon: MessageCircle, n: d?.whatsapp.length },
    { key: "calls", label: "Calls", icon: Phone, n: d?.calls.length },
    { key: "activity", label: "Activity", icon: History },
    { key: "notes", label: "Notes", icon: NotebookPen, n: d?.notes.length },
  ];

  return (
    <Dialog open={!!leadId} onOpenChange={(o) => { if (!o) { onClose(); setTab("whatsapp"); } }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{d?.lead?.name || name || "Lead"}</DialogTitle>
          <DialogDescription>
            {d?.crm
              ? [CRM_NAME[d.crm], d.lead?.assignedTo || "nobody yet", d.lead?.team, d.lead?.status].filter(Boolean).join(" · ")
              : q.isLoading ? "Looking in the CRMs…" : "Not found in any CRM"}
          </DialogDescription>
        </DialogHeader>

        <div className="flex gap-1 border-b border-border/50">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={cn(
                "flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm transition-colors",
                tab === t.key ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <t.icon className="h-4 w-4" />
              {t.label}
              {t.n ? <span className="text-xs text-muted-foreground">{t.n}</span> : null}
            </button>
          ))}
        </div>

        <div className="max-h-[55vh] min-h-56 overflow-y-auto pr-1">
          {q.isLoading ? (
            <div className="flex justify-center py-16"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : q.isError ? (
            <p className="py-10 text-center text-sm text-muted-foreground">Couldn't load this lead. Try again.</p>
          ) : !d ? null : d.unreadable ? (
            <p className="py-10 text-center text-sm text-muted-foreground">{CRM_NAME[d.crm ?? ""] ?? "The CRM"} can't be read just now.</p>
          ) : tab === "whatsapp" ? (
            !d.whatsapp.length ? <Empty text={d.crm ? "No WhatsApp chat with this lead in the CRM." : "No CRM lead, so no chat."} /> : (
              <div className="space-y-2 py-2">
                {d.whatsapp.map((m, i) => (
                  <div key={i} className={cn("flex", m.direction === "out" ? "justify-end" : "justify-start")}>
                    <div className={cn(
                      "max-w-[78%] rounded-xl px-3 py-2 text-sm",
                      m.direction === "out" ? "bg-emerald-500/15 text-foreground" : "bg-muted text-foreground",
                    )}>
                      {m.media && <div className="mb-0.5 text-xs italic text-muted-foreground">{m.media}</div>}
                      {m.body && <div className="whitespace-pre-wrap break-words">{m.body}</div>}
                      <div className="mt-0.5 text-right text-[11px] text-muted-foreground">{when(m.at)}{m.by ? ` · ${m.by}` : ""}</div>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : tab === "calls" ? (
            !d.calls.length ? <Empty text="No 3CX calls with this lead." /> : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border/40 text-left text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">When</th>
                    <th className="py-2 pr-3 font-medium">By</th>
                    <th className="py-2 pr-3 font-medium">Result</th>
                    <th className="py-2 font-medium">Length</th>
                  </tr>
                </thead>
                <tbody>
                  {d.calls.map((c, i) => (
                    <tr key={i} className="border-b border-border/20">
                      <td className="whitespace-nowrap py-2 pr-3">
                        {c.direction === "in" ? <PhoneIncoming className="mr-1.5 inline h-3.5 w-3.5 text-muted-foreground" /> : <PhoneOutgoing className="mr-1.5 inline h-3.5 w-3.5 text-muted-foreground" />}
                        {when(c.at)}
                      </td>
                      <td className="py-2 pr-3">{c.by || "—"}</td>
                      <td className={cn("py-2 pr-3", CALL_RESULT[c.status]?.tone)}>{CALL_RESULT[c.status]?.label ?? c.status}</td>
                      <td className="py-2">{length(c.talkSeconds)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          ) : tab === "activity" ? (
            <ol className="space-y-3 py-2 text-sm">
              {d.activity.map((a, i) => <Step key={`c${i}`} at={a.at} text={a.text} by={a.by} />)}
              {[...d.traffic].reverse().map((a, i) => <Step key={`t${i}`} at={a.at} text={a.text} by="Root" />)}
            </ol>
          ) : !d.notes.length ? <Empty text="No notes on this lead." /> : (
            <ol className="space-y-3 py-2 text-sm">
              {d.notes.map((n, i) => <Step key={i} at={n.at} text={n.text} by={n.by} />)}
            </ol>
          )}
        </div>

        {d?.crmUrl && (
          <div className="flex justify-end">
            <Button size="sm" variant="outline" asChild>
              <a href={d.crmUrl} target="_blank" rel="noreferrer">Open in {CRM_NAME[d.crm ?? ""] ?? "CRM"} <ExternalLink /></a>
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Step({ at, text, by }: { at: string | null; text: string; by: string }) {
  return (
    <li className="border-l-2 border-border pl-3">
      <div className="text-xs text-muted-foreground">{when(at)}{by ? ` · ${by}` : ""}</div>
      <div className="whitespace-pre-wrap break-words">{text}</div>
    </li>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="py-10 text-center text-sm text-muted-foreground">{text}</p>;
}
