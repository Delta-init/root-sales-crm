"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle, CheckCircle2, Circle, Loader2, Mic, Pause, Play, RefreshCw, Search, Trash2, UserRound, X,
} from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/axios";
import { callLength } from "@/lib/calls";
import { cn } from "@/lib/utils";
import {
  CLIENT_BY, CLIENT_KIND, offset, pocketError, pocketWhen,
  type PocketCandidate, type PocketClientKind, type PocketDetail,
} from "@/lib/pocket";

/*
 * One Pocket recording in full (2026-12-07): its audio (Pocket's own link, asked for only when Play is pressed), the
 * summary, the action items, the transcript, who made it and who it was with — the client can be picked from the
 * ones that fitted, typed, or cleared to be matched again — and "Not work", which wipes Root's copy for good. Opened
 * from the Pocket recordings page and from a person's card on their Salesperson / CSE page. Root admins only.
 */

const selectClass = "h-9 rounded-md border border-input bg-background px-2 text-sm";

export function RecordingDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  return (
    <Dialog open={!!id} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-4xl">
        {id && <RecordingBody id={id} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function RecordingBody({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["pocket-recording", id],
    queryFn: async () => (await api.get(`/pocket/recordings/${id}`)).data.data as PocketDetail,
  });
  const [busy, setBusy] = useState<"" | "refetch" | "remove" | "client">("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const refreshLists = () => {
    qc.invalidateQueries({ queryKey: ["pocket-list"] });
    qc.invalidateQueries({ queryKey: ["pocket-person"] });
    qc.invalidateQueries({ queryKey: ["pocket-status"] });
  };
  const put = (d: PocketDetail) => qc.setQueryData(["pocket-recording", id], d);

  const refetch = async () => {
    setBusy("refetch");
    try {
      put((await api.post(`/pocket/recordings/${id}/refetch`)).data.data as PocketDetail);
      refreshLists();
      toast.success("Asked Pocket again");
    } catch (e) { toast.error(pocketError(e)); } finally { setBusy(""); }
  };
  const remove = async () => {
    setBusy("remove");
    try {
      await api.delete(`/pocket/recordings/${id}`);
      refreshLists();
      toast.success("Taken out — Root no longer keeps this recording");
      onClose();
    } catch (e) { toast.error(pocketError(e)); } finally { setBusy(""); setConfirmRemove(false); }
  };
  const saveClient = async (body: { name: string; kind?: string; portal?: string; id?: string }) => {
    setBusy("client");
    try {
      put((await api.patch(`/pocket/recordings/${id}/client`, body)).data.data as PocketDetail);
      refreshLists();
      toast.success(body.name ? "Client saved" : "Cleared — matched again");
    } catch (e) { toast.error(pocketError(e)); } finally { setBusy(""); }
  };

  if (q.isPending) {
    return <div className="space-y-3"><Skeleton className="h-7 w-2/3" /><Skeleton className="h-4 w-1/2" /><Skeleton className="h-40 w-full" /></div>;
  }
  if (q.isError || !q.data) {
    return (
      <div className="flex gap-2 py-6 text-sm text-amber-400">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {pocketError(q.error) || "Could not open this recording."}
      </div>
    );
  }
  const d = q.data;
  const r = d.recorder;
  const failed = d.state === "fetch_failed";

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-start gap-2 text-left text-lg">
          <Mic className="mt-1 h-4 w-4 shrink-0 text-primary" /> <span>{d.title}</span>
        </DialogTitle>
        <DialogDescription className="text-left">
          {pocketWhen(d.recordingAt)} (Dubai){d.durationSec ? ` · ${callLength(d.durationSec)}` : ""}{d.language ? ` · ${d.language}` : ""}
          {" · "}from Pocket by {d.via === "webhook" ? "its webhook" : d.via === "hand" ? "hand" : "the poll"}
        </DialogDescription>
      </DialogHeader>

      {failed && (
        <Note tone="amber">Pocket couldn&apos;t give this recording yet{d.lastError ? ` — ${d.lastError}` : ""}. Root asks again on every poll.</Note>
      )}
      {!failed && d.needsFetch && (
        <Note tone="amber">Pocket couldn&apos;t be asked for this one last time, so this is the copy its webhook sent{d.lastError ? ` (${d.lastError})` : ""}. Root asks again on the next poll.</Note>
      )}

      {/* Who made it, and who it was with */}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-md border border-border/60 p-3">
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Made by</p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 font-medium">
            <UserRound className="h-4 w-4 text-muted-foreground" /> {r.name}
            {r.portalName && <Badge variant="outline" className="py-0 text-[11px]">{r.portalName}</Badge>}
            {r.how === "map" && <Badge variant="secondary" className="py-0 text-[11px]">mapped by hand</Badge>}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {[r.role, r.email, !r.portal && r.email ? "nobody Root knows — map them on the Connection tab" : ""].filter(Boolean).join(" · ") || "No address from Pocket"}
          </p>
        </div>
        <ClientBox d={d} busy={busy === "client"} onSave={saveClient} />
      </div>

      {!failed && <AudioPlayer id={id} />}

      {/* Summary */}
      {(d.summary.markdown || d.summary.bullets.length > 0) && (
        <Section title={d.summary.title || "Summary"}>
          {d.summary.bullets.length > 0 && (
            <ul className="mb-2 list-disc space-y-0.5 pl-5 text-sm">{d.summary.bullets.map((b, i) => <li key={i}>{b}</li>)}</ul>
          )}
          {d.summary.markdown && <MarkdownText text={d.summary.markdown} />}
        </Section>
      )}

      {d.actionItems.length > 0 && (
        <Section title={`Action items · ${d.actionItems.filter((a) => !a.done).length} open of ${d.actionItems.length}`}>
          <ul className="space-y-1 text-sm">
            {d.actionItems.map((a, i) => (
              <li key={a.id || i} className="flex items-start gap-2">
                {a.done ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" /> : <Circle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />}
                <span className={cn(a.done && "text-muted-foreground line-through")}>{a.title}</span>
                {a.dueDate && <span className="ml-auto shrink-0 text-xs text-muted-foreground">due {a.dueDate.slice(0, 10)}</span>}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Transcript segments={d.transcript} />

      {d.matchError && <p className="text-xs text-muted-foreground">Matching said: {d.matchError}</p>}

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/40 pt-3">
        <Button size="sm" variant="outline" onClick={refetch} disabled={!!busy}>
          {busy === "refetch" ? <Loader2 className="animate-spin" /> : <RefreshCw />} Ask Pocket again
        </Button>
        {!confirmRemove ? (
          <Button size="sm" variant="outline" className="text-rose-500" onClick={() => setConfirmRemove(true)} disabled={!!busy}>
            <Trash2 /> Not work
          </Button>
        ) : (
          <span className="flex flex-wrap items-center gap-2 rounded-md border border-rose-500/40 bg-rose-500/5 px-2 py-1 text-xs">
            Root&apos;s copy is wiped for good and never brought back. Pocket keeps its own.
            <Button size="sm" variant="destructive" className="h-7" onClick={remove} disabled={!!busy}>
              {busy === "remove" && <Loader2 className="animate-spin" />} Yes, take it out
            </Button>
            <Button size="sm" variant="ghost" className="h-7" onClick={() => setConfirmRemove(false)} disabled={!!busy}>Keep it</Button>
          </span>
        )}
      </div>
    </>
  );
}

/* ── who it was with ─────────────────────────────────────────────────────────────────────────────────────────── */

function ClientBox({ d, busy, onSave }: { d: PocketDetail; busy: boolean; onSave: (b: { name: string; kind?: string; portal?: string; id?: string }) => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<PocketClientKind>("manual");
  useEffect(() => { setEditing(false); setName(""); setKind("manual"); }, [d.id, d.client?.name]);
  const c = d.client;
  const pick = (x: PocketCandidate) => onSave({ name: x.name, kind: x.kind, portal: x.portal, id: x.id });

  return (
    <div className="rounded-md border border-border/60 p-3">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">With</p>
      {c ? (
        <>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 font-medium">
            {c.name}
            <Badge variant="outline" className="py-0 text-[11px]">{CLIENT_KIND[c.kind] ?? c.kind}</Badge>
            {c.portalName && <Badge variant="outline" className="py-0 text-[11px]">{c.portalName}</Badge>}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {[CLIENT_BY[c.by], c.by === "hand" ? "" : c.detail, c.by === "hand" && c.setBy ? `by ${c.setBy}` : ""].filter(Boolean).join(" · ")}
          </p>
        </>
      ) : d.candidates.length > 0 ? (
        <p className="mt-1 text-sm text-muted-foreground">{d.candidates.length} fit — pick the one it was:</p>
      ) : (
        <p className="mt-1 text-sm text-muted-foreground">Nobody found — no call or meeting of theirs at that time.</p>
      )}

      {!c && d.candidates.length > 0 && (
        <ul className="mt-2 space-y-1">
          {d.candidates.map((x, i) => (
            <li key={`${x.portal}-${x.id}-${i}`} className="flex items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 truncate"><span className="font-medium">{x.name}</span> <span className="text-xs text-muted-foreground">{CLIENT_KIND[x.kind]} · {x.detail}</span></span>
              <Button size="sm" variant="outline" className="h-7" disabled={busy} onClick={() => pick(x)}>This one</Button>
            </li>
          ))}
        </ul>
      )}

      {editing ? (
        <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onSave({ name: name.trim(), kind }); }}>
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Who it was with" className="h-9 min-w-0 flex-1" maxLength={160} />
          <select className={selectClass} value={kind} onChange={(e) => setKind(e.target.value as PocketClientKind)} aria-label="What they are">
            {(["manual", "lead", "student", "meeting"] as const).map((k) => <option key={k} value={k}>{CLIENT_KIND[k]}</option>)}
          </select>
          <Button size="sm" type="submit" disabled={busy || !name.trim()}>{busy && <Loader2 className="animate-spin" />} Save</Button>
          <Button size="sm" type="button" variant="ghost" onClick={() => setEditing(false)} aria-label="Cancel"><X /></Button>
        </form>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" className="h-7" disabled={busy} onClick={() => { setEditing(true); setName(c?.by === "hand" ? c.name : ""); }}>
            {c ? "Change" : "Type who it was"}
          </Button>
          {c && (
            <Button size="sm" variant="ghost" className="h-7" disabled={busy} onClick={() => onSave({ name: "" })}>
              {busy && <Loader2 className="animate-spin" />} Clear and match again
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/* ── the audio ───────────────────────────────────────────────────────────────────────────────────────────────── */

/** Pocket signs a link to the audio for 10 minutes; asked for only when Play is pressed, so it is never stale. */
function AudioPlayer({ id }: { id: string }) {
  const [state, setState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  useEffect(() => { setState("idle"); setUrl(""); }, [id]);
  const load = async () => {
    setState("loading");
    try {
      setUrl((await api.get(`/pocket/recordings/${id}/audio-link`)).data.data.url as string);
      setState("ready");
    } catch (e) {
      setError(pocketError(e) || "Could not open it");
      setState("error");
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 p-2">
      {state === "ready" ? (
        <>
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <audio controls autoPlay preload="none" src={url} className="h-9 w-full max-w-md" onError={() => { setError("The recording could not be played"); setState("error"); }} />
          <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => setState("idle")} aria-label="Close the player"><Pause className="h-4 w-4" /></Button>
        </>
      ) : (
        <>
          <Button size="sm" variant="outline" onClick={load} disabled={state === "loading"}>
            {state === "loading" ? <Loader2 className="animate-spin" /> : <Play />} Play the recording
          </Button>
          <span className="text-xs text-muted-foreground">{state === "error" ? <span className="text-amber-400">{error}</span> : "Played from Pocket — nothing is downloaded to Root."}</span>
        </>
      )}
    </div>
  );
}

/* ── the transcript ──────────────────────────────────────────────────────────────────────────────────────────── */

function Transcript({ segments }: { segments: PocketDetail["transcript"] }) {
  const [typed, setTyped] = useState("");
  const term = typed.trim().toLowerCase();
  const lines = useMemo(() => (term ? segments.filter((s) => s.text.toLowerCase().includes(term) || (s.name || s.speaker).toLowerCase().includes(term)) : segments), [segments, term]);
  if (!segments.length) return <Section title="Transcript"><p className="text-sm text-muted-foreground">Pocket gave no transcript for this recording.</p></Section>;
  return (
    <Section
      title={`Transcript · ${segments.length} line${segments.length === 1 ? "" : "s"}`}
      right={(
        <span className="relative">
          <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-muted-foreground" />
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Find in the transcript" className="h-8 w-56 pl-7 text-xs" />
        </span>
      )}
    >
      <div className="max-h-80 space-y-1.5 overflow-auto pr-1 text-sm">
        {lines.length ? lines.map((s, i) => (
          <div key={i} className="grid grid-cols-[3.25rem_1fr] gap-2">
            <span className="pt-0.5 text-xs tabular-nums text-muted-foreground">{offset(s.start)}</span>
            <p><span className="mr-1.5 font-medium text-primary">{s.name || s.speaker || "Speaker"}</span>{s.text}</p>
          </div>
        )) : <p className="text-muted-foreground">Nothing in the transcript says that.</p>}
      </div>
    </Section>
  );
}

/* ── small pieces ────────────────────────────────────────────────────────────────────────────────────────────── */

function Section({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {right}
      </div>
      {children}
    </section>
  );
}

function Note({ tone, children }: { tone: "amber"; children: React.ReactNode }) {
  return (
    <div className={cn("flex gap-2 rounded-md border p-2.5 text-sm", tone === "amber" && "border-amber-500/40 bg-amber-500/5 text-muted-foreground")}>
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" /><span>{children}</span>
    </div>
  );
}

/**
 * Pocket's summary is markdown. Shown as text — headings, bullets, numbered lines and **bold** kept — and never as
 * HTML: nothing Pocket sends is put into the page as markup.
 */
function MarkdownText({ text }: { text: string }) {
  const bold = (line: string) => line.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    /^\*\*[^*]+\*\*$/.test(part) ? <strong key={i}>{part.slice(2, -2)}</strong> : <Fragment key={i}>{part}</Fragment>);
  return (
    <div className="space-y-1 text-sm leading-relaxed">
      {text.split(/\r?\n/).map((raw, i) => {
        const line = raw.trimEnd();
        if (!line.trim()) return <div key={i} className="h-1" />;
        const h = line.match(/^#{1,6}\s+(.*)$/);
        if (h) return <p key={i} className="pt-1 font-semibold">{bold(h[1]!)}</p>;
        const b = line.match(/^\s*[-*•]\s+(.*)$/);
        if (b) return <p key={i} className="flex gap-2 pl-2"><span className="text-muted-foreground">•</span><span>{bold(b[1]!)}</span></p>;
        const n = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
        if (n) return <p key={i} className="flex gap-2 pl-2"><span className="tabular-nums text-muted-foreground">{n[1]}.</span><span>{bold(n[2]!)}</span></p>;
        return <p key={i}>{bold(line)}</p>;
      })}
    </div>
  );
}
