"use client";

import { Fragment, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AxiosError } from "axios";
import { Mail } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/axios";
import { cn } from "@/lib/utils";

/**
 * Email logs (2026-12-18): every email the Root portal itself sends — sign-in codes and backup alerts — sent or
 * failed, with the full text, sign-in codes included. Only Root's own mail; other portals keep their own. Kept 180 days.
 * Root admins only.
 */
interface EmailLog { _id: string; kind: "LOGIN_CODE" | "BACKUP_ALERT"; to: string[]; from: string; subject: string; body: string; status: "SENT" | "FAILED" | "NOT_CONFIGURED"; error: string; messageId: string; durationMs: number; at: string }
interface Answer { items: EmailLog[]; total: number; page: number; limit: number; last30: { kind: string; status: string; n: number }[] }

const KIND: Record<string, string> = { LOGIN_CODE: "Sign-in code", BACKUP_ALERT: "Backup alert" };
const STATUS: Record<string, { label: string; variant: "success" | "destructive" | "warning" }> = {
  SENT: { label: "Sent", variant: "success" }, FAILED: { label: "Failed", variant: "destructive" }, NOT_CONFIGURED: { label: "Not sent: no SMTP", variant: "warning" },
};
const when = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dubai", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(iso));
const sel = "h-9 rounded-md border border-input bg-background px-2 text-sm";

export default function EmailLogsPage() {
  const [f, setF] = useState({ kind: "", status: "", q: "", from: "", to: "" });
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const params = Object.fromEntries(Object.entries({ ...f, page: String(page), limit: "50" }).filter(([, v]) => v));
  const logs = useQuery({ queryKey: ["email-logs", params], queryFn: async () => (await api.get("/email-logs", { params })).data.data as Answer, retry: false });
  const set = (k: keyof typeof f, v: string) => { setF({ ...f, [k]: v }); setPage(1); };
  const count = (kind: string, status: string) => logs.data?.last30.filter((r) => (!kind || r.kind === kind) && r.status === status).reduce((s, r) => s + r.n, 0) ?? 0;
  const forbidden = logs.error instanceof AxiosError && logs.error.response?.status === 403;
  const pages = logs.data ? Math.max(1, Math.ceil(logs.data.total / logs.data.limit)) : 1;
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3"><Mail className="h-6 w-6 text-primary" /><div><h1 className="text-2xl font-semibold">Email logs</h1><p className="text-sm text-muted-foreground">Every email the Root portal sends — sign-in codes and backup alerts — and whether it went out, with the full text. Only root admins can see this page. Kept for 180 days.</p></div></div>
      {forbidden && <p className="text-sm text-muted-foreground">Only root admins can see the email logs.</p>}
      {logs.data && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {[["Sent, last 30 days", count("", "SENT")], ["Failed, last 30 days", count("", "FAILED")], ["Sign-in codes sent", count("LOGIN_CODE", "SENT")], ["Backup alerts sent", count("BACKUP_ALERT", "SENT")]].map(([l, n]) => (
            <Card key={String(l)}><CardContent className="pt-4"><p className="text-xs text-muted-foreground">{l}</p><p className={cn("text-2xl font-semibold tabular-nums", l === "Failed, last 30 days" && Number(n) > 0 && "text-destructive")}>{n}</p></CardContent></Card>
          ))}
        </div>
      )}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Sent mail</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Input className="w-64" placeholder="Search recipient or subject" value={f.q} onChange={(e) => set("q", e.target.value)} />
            <select className={sel} value={f.kind} onChange={(e) => set("kind", e.target.value)} aria-label="Kind"><option value="">Every kind</option>{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <select className={sel} value={f.status} onChange={(e) => set("status", e.target.value)} aria-label="Status"><option value="">Every status</option>{Object.entries(STATUS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}</select>
            <Input type="date" className="w-40" value={f.from} onChange={(e) => set("from", e.target.value)} aria-label="From" />
            <Input type="date" className="w-40" value={f.to} onChange={(e) => set("to", e.target.value)} aria-label="To" />
          </div>
          {logs.isLoading && <Skeleton className="h-40 w-full" />}
          {logs.data && (logs.data.items.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">No email matches.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2 pr-3 font-normal">When (Dubai)</th><th className="py-2 pr-3 font-normal">Kind</th><th className="py-2 pr-3 font-normal">To</th><th className="py-2 pr-3 font-normal">Subject</th><th className="py-2 pr-3 font-normal">Status</th></tr></thead>
                <tbody>{logs.data.items.map((e) => (
                  <Fragment key={e._id}>
                    <tr className="cursor-pointer border-b align-top hover:bg-muted/40" onClick={() => setOpen(open === e._id ? null : e._id)}>
                      <td className="whitespace-nowrap py-2 pr-3 tabular-nums">{when(e.at)}</td>
                      <td className="py-2 pr-3">{KIND[e.kind] ?? e.kind}</td>
                      <td className="py-2 pr-3">{e.to.join(", ")}</td>
                      <td className="py-2 pr-3">{e.subject}</td>
                      <td className="py-2 pr-3"><Badge variant={STATUS[e.status].variant}>{STATUS[e.status].label}</Badge>{e.error && <div className="mt-1 text-xs text-destructive">{e.error}</div>}</td>
                    </tr>
                    {open === e._id && (
                      <tr className="border-b"><td colSpan={5} className="bg-muted/20 p-3 text-xs">
                        <p>From {e.from || "—"} · {e.durationMs} ms{e.messageId ? ` · message id ${e.messageId}` : ""}</p>
                        {e.body ? <pre className="mt-2 whitespace-pre-wrap font-sans">{e.body}</pre> : <p className="mt-2 text-muted-foreground">{e.kind === "LOGIN_CODE" ? "Sent before full logging was switched on: the code wasn't kept." : "No content kept."}</p>}
                      </td></tr>
                    )}
                  </Fragment>
                ))}</tbody>
              </table>
              <div className="mt-3 flex items-center gap-2 text-sm"><Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button><span className="text-muted-foreground">Page {page} of {pages} · {logs.data.total} emails</span><Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button></div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
