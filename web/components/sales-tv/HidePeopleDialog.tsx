"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { EyeOff, Loader2, Search } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, apiErrorMessage } from "@/lib/axios";

/*
 * Hide people on the Sales TV / Manager TV (the user, 2026-12-09): everybody the screen could show, a CRM at a time,
 * ticked to keep them off it. Saved for that screen only — the signed-in page and the open link both leave them out
 * within a minute; their figures still count in the CRM's total. Root admins only (the API refuses anybody else).
 */
type Screen = "sales-tv" | "manager-tv";
interface Person { id: string; name: string; team: string }
interface CrmList { code: "delta" | "draw" | "remote"; name: string; status: string; error: string | null; people: Person[] }
interface Hidden { crm: CrmList["code"]; id: string; name: string }
interface Answer { screen: Screen; hidden: Hidden[]; crms: CrmList[] }

const keyOf = (crm: string, id: string) => `${crm}:${id}`;

export function HidePeopleButton({ screen, onSaved }: { screen: Screen; onSaved?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)} data-testid="hide-people">
        <EyeOff className="h-4 w-4" /> Hide people
      </Button>
      {open && <HidePeopleDialog screen={screen} onClose={() => setOpen(false)} onSaved={onSaved} />}
    </>
  );
}

function HidePeopleDialog({ screen, onClose, onSaved }: { screen: Screen; onClose: () => void; onSaved?: () => void }) {
  const [data, setData] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Map<string, Hidden>>(new Map());
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    api.get<{ data: Answer }>(`/tv-hide/${screen}`, { timeout: 60_000 })
      .then(({ data: r }) => {
        if (!live) return;
        setData(r.data);
        setPicked(new Map(r.data.hidden.map((h) => [keyOf(h.crm, h.id), h])));
      })
      .catch((err) => live && setError(apiErrorMessage(err)));
    return () => { live = false; };
  }, [screen]);

  // Each CRM's people, and anybody hidden who is no longer in its table (so they can be shown again).
  const lists = useMemo(() => (data?.crms ?? []).map((c) => {
    const ids = new Set(c.people.map((p) => p.id));
    const gone = (data?.hidden ?? []).filter((h) => h.crm === c.code && !ids.has(h.id)).map((h) => ({ id: h.id, name: h.name || h.id, team: "not in the table now" }));
    const q = query.trim().toLowerCase();
    const people = [...c.people, ...gone]
      .filter((p) => !q || p.name.toLowerCase().includes(q) || p.team.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { ...c, people };
  }), [data, query]);

  const toggle = (crm: CrmList["code"], p: Person) => setPicked((m) => {
    const next = new Map(m);
    const k = keyOf(crm, p.id);
    if (next.has(k)) next.delete(k); else next.set(k, { crm, id: p.id, name: p.name });
    return next;
  });

  const save = async () => {
    setSaving(true);
    try {
      await api.put(`/tv-hide/${screen}`, { people: Array.from(picked.values()) });
      toast.success(picked.size ? `${picked.size} hidden on the ${screen === "sales-tv" ? "Sales" : "Manager"} TV` : "Everybody shown");
      onSaved?.();
      onClose();
    } catch (err) {
      toast.error(apiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Hide people · {screen === "sales-tv" ? "Sales TV" : "Manager TV"}</DialogTitle>
          <DialogDescription>
            Ticked people are left off this TV — here and on the public link, within a minute. Their figures still count in their team&apos;s total. The other TV keeps its own list.
          </DialogDescription>
        </DialogHeader>

        {error && <p className="text-sm text-destructive">{error}</p>}
        {!data && !error && <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading everybody…</div>}
        {data && (
          <div className="space-y-4">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search a name or team" className="pl-8" />
            </div>
            <div className="grid gap-4 md:grid-cols-3">
              {lists.map((c) => (
                <div key={c.code} className="rounded-lg border p-3" data-testid={`hide-crm-${c.code}`}>
                  <p className="mb-2 text-sm font-semibold">{c.name}</p>
                  {c.status !== "ok" && c.error && <p className="mb-2 text-xs text-destructive">{c.error}</p>}
                  {c.people.length === 0 && <p className="text-xs text-muted-foreground">Nobody</p>}
                  <ul className="space-y-1">
                    {c.people.map((p) => (
                      <li key={p.id}>
                        <label className="flex cursor-pointer items-start gap-2 rounded px-1 py-0.5 text-sm hover:bg-muted">
                          <input type="checkbox" className="mt-0.5" checked={picked.has(keyOf(c.code, p.id))} onChange={() => toggle(c.code, p)} />
                          <span className="min-w-0">
                            <span className="block truncate">{p.name}</span>
                            {p.team && <span className="block truncate text-xs text-muted-foreground">{p.team}</span>}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        )}

        <DialogFooter>
          <span className="mr-auto self-center text-sm text-muted-foreground">{picked.size} hidden</span>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={save} disabled={!data || saving}>{saving && <Loader2 className="h-4 w-4 animate-spin" />} Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
