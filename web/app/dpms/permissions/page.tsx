"use client";

import { Suspense, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, KeyRound, Minus, Plus, ShieldCheck, ShieldX, X } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, apiErrorMessage } from "@/lib/axios";
import { cn } from "@/lib/utils";
import { EmptyState, Notice, PageHeader, QueryState, selectClass } from "@/components/dpms/parts";
import { AuditList } from "@/components/dpms/AuditList";
import { day, dubaiToday, get, type AuditEvent, type EmployeeRow, type Facets, type Me, type Page } from "@/components/dpms/api";
import { GRANT_STATUS, LINK_STATUS, SCOPE_LABEL, type Effective, type Grant, type IdentityLink, type PermissionDef, type PrincipalRow, type Registry, type Role, type ScopeType } from "@/components/dpms/permissionsApi";

export default function PermissionsPage() {
  return (
    <Suspense fallback={null}>
      <Permissions />
    </Suspense>
  );
}

const TABS = [
  { key: "roles", label: "Roles" },
  { key: "matrix", label: "Permission matrix" },
  { key: "access", label: "User access" },
  { key: "identity", label: "Identity links" },
  { key: "preview", label: "Effective access" },
  { key: "history", label: "Access history" },
] as const;

function Permissions() {
  const router = useRouter();
  const params = useSearchParams();
  const tab = (params.get("tab") ?? "roles") as (typeof TABS)[number]["key"];
  const me = useQuery({ queryKey: ["dpms", "me"], queryFn: () => get<Me>("/me") });
  const registry = useQuery({ queryKey: ["dpms", "security", "registry"], queryFn: () => get<Registry>("/security/permissions") });
  const roles = useQuery({ queryKey: ["dpms", "security", "roles"], queryFn: () => get<Role[]>("/security/roles") });

  return (
    <div className="space-y-6">
      <PageHeader icon={ShieldCheck} title="Permissions" description="Who may see and do what in DPMS, over which part of the organization, and from when to when. Nothing is allowed unless a grant allows it. Every change is recorded.">
        {me.data && <Badge variant={me.data.mode === "grants" ? "success" : "outline"}>{me.data.mode === "grants" ? "Grants mode" : "Root-admin mode"}</Badge>}
      </PageHeader>
      {me.data?.mode === "root_only" && (
        <Notice icon={KeyRound} title="DPMS is still in root-admin mode" tone="warn">
          Only Root root admins can open DPMS, and they pass every check, as before. Roles and grants made here apply when the server is switched to grants mode (DPMS_AUTHZ_MODE=grants), after Task 03 is approved. Nothing here gives anybody access before then.
        </Notice>
      )}
      <div className="flex flex-wrap gap-1 rounded-lg border p-1" role="tablist">
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => router.replace(`/dpms/permissions?tab=${t.key}`)}
            className={cn("rounded-md px-3 py-1.5 text-sm transition-colors", tab === t.key ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
            {t.label}
          </button>
        ))}
      </div>
      <QueryState query={roles} what="the roles" retry={() => roles.refetch()} />
      {registry.data && roles.data && (
        <>
          {tab === "roles" && <RolesTab registry={registry.data} roles={roles.data} />}
          {tab === "matrix" && <MatrixTab registry={registry.data} roles={roles.data} />}
          {tab === "access" && <AccessTab roles={roles.data} me={me.data} />}
          {tab === "identity" && <IdentityTab />}
          {tab === "preview" && <PreviewTab registry={registry.data} />}
          {tab === "history" && <HistoryTab />}
        </>
      )}
    </div>
  );
}

/** A destructive action that asks for its reason in place, then confirms. */
function ReasonButton({ label, placeholder, busy, onConfirm, tone = "destructive" }: { label: string; placeholder: string; busy: boolean; onConfirm: (reason: string) => void; tone?: "destructive" | "default" }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  if (!open) return <Button variant="ghost" size="sm" className={tone === "destructive" ? "text-destructive" : "text-primary"} onClick={() => setOpen(true)}>{label}</Button>;
  return (
    <div className="ml-auto flex w-64 flex-col gap-1.5 text-left">
      <Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder={placeholder} className="h-8 text-xs" />
      <div className="flex justify-end gap-1">
        <Button variant="ghost" size="sm" onClick={() => { setOpen(false); setReason(""); }}>Cancel</Button>
        <Button variant={tone === "destructive" ? "destructive" : "default"} size="sm" disabled={busy || reason.trim().length < 5} onClick={() => { onConfirm(reason.trim()); setOpen(false); setReason(""); }}>{label}</Button>
      </div>
    </div>
  );
}

/* ── Roles directory and editor ───────────────────────────────────────────── */

function RolesTab({ registry, roles }: { registry: Registry; roles: Role[] }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Role | "new" | null>(null);
  const archive = useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason: string }) => (await api.post(`/dpms/security/roles/${id}/archive`, { reason })).data,
    onSuccess: () => { toast.success("Role archived"); qc.invalidateQueries({ queryKey: ["dpms", "security"] }); },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't archive the role")),
  });
  return (
    <div className="space-y-6">
      {editing && <RoleEditor registry={registry} role={editing === "new" ? null : editing} onDone={() => setEditing(null)} />}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-2">
          <CardTitle className="text-base">Roles directory</CardTitle>
          <Button size="sm" onClick={() => setEditing("new")}><Plus className="mr-1 h-4 w-4" /> New role</Button>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="py-2 pr-3 font-normal">Role</th>
                <th className="py-2 pr-3 font-normal">Can be granted at</th>
                <th className="py-2 pr-3 text-right font-normal">Permissions</th>
                <th className="py-2 pr-3 text-right font-normal">Active grants</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {roles.map((r) => (
                <tr key={r._id} className={cn("border-b align-top last:border-0", r.status === "archived" && "opacity-60")}>
                  <td className="py-2.5 pr-3">
                    <div className="font-medium">{r.name} {r.template && <Badge variant="outline" className="ml-1">Starting role</Badge>} {r.status === "archived" && <Badge variant="secondary" className="ml-1">Archived</Badge>}</div>
                    <p className="text-xs text-muted-foreground">{r.description}</p>
                  </td>
                  <td className="py-2.5 pr-3 text-muted-foreground">{r.scopes.map((s) => SCOPE_LABEL[s]).join(", ")}</td>
                  <td className="py-2.5 pr-3 text-right tabular-nums">{r.permissions.length}</td>
                  <td className="py-2.5 pr-3 text-right tabular-nums">{r.activeGrants}</td>
                  <td className="whitespace-nowrap py-2.5 text-right">
                    {r.status === "active" && (
                      <>
                        <Button variant="ghost" size="sm" onClick={() => setEditing(r)}>Edit</Button>
                        <ReasonButton label="Archive" placeholder="Why archive it? Its grants stop granting anything." busy={archive.isPending} onConfirm={(reason) => archive.mutate({ id: r._id, reason })} />
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

function RoleEditor({ registry, role, onDone }: { registry: Registry; role: Role | null; onDone: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(role?.name ?? "");
  const [description, setDescription] = useState(role?.description ?? "");
  const [perms, setPerms] = useState<Set<string>>(new Set(role?.permissions ?? []));
  const [scopes, setScopes] = useState<Set<ScopeType>>(new Set(role?.scopes ?? []));
  const modules = useMemo(() => {
    const m = new Map<string, PermissionDef[]>();
    for (const p of registry.permissions) m.set(p.module, [...(m.get(p.module) ?? []), p]);
    return Array.from(m.entries());
  }, [registry]);
  const save = useMutation({
    mutationFn: async () => {
      const body = { name, description, permissions: Array.from(perms), scopes: Array.from(scopes) };
      return role ? (await api.put(`/dpms/security/roles/${role._id}`, { ...body, expected_revision: role.revision })).data : (await api.post("/dpms/security/roles", body)).data;
    },
    onSuccess: () => { toast.success(role ? "Role saved" : "Role created"); qc.invalidateQueries({ queryKey: ["dpms", "security"] }); onDone(); },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't save the role")),
  });
  const toggle = <T,>(set: Set<T>, v: T, on: (s: Set<T>) => void) => { const n = new Set(set); if (n.has(v)) n.delete(v); else n.add(v); on(n); };
  return (
    <Card className="border-primary/50">
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-base">{role ? `Edit ${role.name}` : "New role"}</CardTitle>
        <Button variant="ghost" size="sm" onClick={onDone} aria-label="Close"><X className="h-4 w-4" /></Button>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-muted-foreground">Name<Input value={name} onChange={(e) => setName(e.target.value)} className="mt-1" /></label>
          <label className="text-muted-foreground">Description<Input value={description} onChange={(e) => setDescription(e.target.value)} className="mt-1" /></label>
        </div>
        <div>
          <p className="mb-1.5 text-muted-foreground">Can be granted at</p>
          <div className="flex flex-wrap gap-2">
            {registry.scopes.map((s) => (
              <label key={s} className={cn("flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5", scopes.has(s) && "border-primary/60 bg-primary/10")}>
                <input type="checkbox" checked={scopes.has(s)} onChange={() => toggle(scopes, s, setScopes)} /> {SCOPE_LABEL[s]}
              </label>
            ))}
          </div>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          {modules.map(([mod, list]) => (
            <div key={mod}>
              <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{mod}</p>
              {list.map((p) => (
                <label key={p.key} className="flex items-start gap-2 py-1">
                  <input type="checkbox" className="mt-1" checked={perms.has(p.key)} onChange={() => toggle(perms, p.key, setPerms)} />
                  <span>
                    {p.label} <span className="font-mono text-[11px] text-muted-foreground">{p.key}</span>
                    {!p.live && <span className="ml-1 text-[11px] text-amber-600 dark:text-amber-400">(for a later module)</span>}
                  </span>
                </label>
              ))}
            </div>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">The server refuses a role you hold being widened by you, and any change that would leave nobody able to manage security over the group.</p>
        <Button onClick={() => save.mutate()} disabled={save.isPending || !name.trim() || !perms.size || !scopes.size}>{role ? "Save role" : "Create role"}</Button>
      </CardContent>
    </Card>
  );
}

/* ── Permission matrix ────────────────────────────────────────────────────── */

function MatrixTab({ registry, roles }: { registry: Registry; roles: Role[] }) {
  const active = roles.filter((r) => r.status === "active");
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Permission matrix</CardTitle>
        <p className="text-sm text-muted-foreground">Which role holds which permission. A grant applies only the permissions that make sense at its scope. Amber rows are registered for modules still to come: they grant nothing yet.</p>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b">
              <th className="sticky left-0 bg-card py-2 pr-3 text-left font-normal text-muted-foreground">Permission</th>
              {active.map((r) => <th key={r._id} className="px-1.5 py-2 text-center font-medium [writing-mode:vertical-rl] rotate-180" title={r.description}>{r.name}</th>)}
            </tr>
          </thead>
          <tbody>
            {registry.permissions.map((p) => (
              <tr key={p.key} className={cn("border-b last:border-0", !p.live && "bg-amber-500/5")}>
                <td className="sticky left-0 bg-card py-1.5 pr-3">{p.label}<span className="ml-1 font-mono text-[10px] text-muted-foreground">{p.key}</span></td>
                {active.map((r) => (
                  <td key={r._id} className="px-1.5 py-1.5 text-center">
                    {r.permissions.includes(p.key) ? <Check className="mx-auto h-3.5 w-3.5 text-primary" /> : <Minus className="mx-auto h-3 w-3 text-muted-foreground/30" />}
                  </td>
                ))}
              </tr>
            ))}
            <tr className="border-t">
              <td className="sticky left-0 bg-card py-2 pr-3 text-muted-foreground">Granted at</td>
              {active.map((r) => <td key={r._id} className="px-1.5 py-2 text-center text-[10px] text-muted-foreground">{r.scopes.map((s) => s.slice(0, 4)).join(" ")}</td>)}
            </tr>
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

/* ── User access assignments ──────────────────────────────────────────────── */

function PersonPicker({ value, onChange }: { value: string; onChange: (id: string, p?: PrincipalRow) => void }) {
  const [q, setQ] = useState("");
  const people = useQuery({ queryKey: ["dpms", "security", "principals", q], queryFn: () => get<PrincipalRow[]>("/security/principals", { q }) });
  return (
    <div className="space-y-1">
      <Input placeholder="Search Root users by name or email" value={q} onChange={(e) => setQ(e.target.value)} />
      <select className={cn(selectClass, "w-full")} value={value} onChange={(e) => onChange(e.target.value, people.data?.find((p) => p.id === e.target.value))}>
        <option value="">{people.data?.length ? `Pick a person (${people.data.length} found)` : "Nobody found"}</option>
        {(people.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name} · {p.email}{p.employee ? ` · HRMS ${p.employee.hrmsId} (verified)` : p.suggested ? ` · HRMS ${p.suggested.hrmsId}? (not verified)` : " · no HRMS link"}</option>)}
      </select>
    </div>
  );
}

function ScopePicker({ scopeType, value, onChange }: { scopeType: ScopeType | ""; value: string; onChange: (v: string) => void }) {
  const facets = useQuery({ queryKey: ["dpms", "facets", "today"], queryFn: () => get<Facets>("/facets"), enabled: ["COMPANY", "DEPARTMENT", "TEAM"].includes(scopeType) });
  const [q, setQ] = useState("");
  const people = useQuery({ queryKey: ["dpms", "employees", "pick", q], queryFn: () => get<Page<EmployeeRow>>("/employees", { q, status: "all", limit: "20" }), enabled: scopeType === "EMPLOYEE" });
  if (scopeType === "GROUP") return <p className="text-sm text-muted-foreground">The whole group: every company.</p>;
  if (scopeType === "SELF") return <p className="text-sm text-muted-foreground">Their own record only, through the HRMS employee their work email matches.</p>;
  if (scopeType === "EMPLOYEE") {
    return (
      <div className="space-y-1">
        <Input placeholder="Search employees" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className={cn(selectClass, "w-full")} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Pick an employee</option>
          {people.data?.items.map((e) => <option key={e.id} value={e.id}>{e.name} · {e.company?.name ?? ""}</option>)}
        </select>
      </div>
    );
  }
  const list = scopeType === "COMPANY" ? facets.data?.companies : scopeType === "DEPARTMENT" ? facets.data?.departments : facets.data?.teams;
  return (
    <select className={cn(selectClass, "w-full")} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Pick a {scopeType.toLowerCase()}</option>
      {(list ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}{u.departmentName ? ` · ${u.departmentName}` : u.companyName ? ` · ${u.companyName}` : ""}</option>)}
    </select>
  );
}

function AccessTab({ roles, me }: { roles: Role[]; me?: Me }) {
  const qc = useQueryClient();
  const [show, setShow] = useState<"current" | "all">("current");
  const grants = useQuery({ queryKey: ["dpms", "security", "grants"], queryFn: () => get<Grant[]>("/security/grants") });
  const [open, setOpen] = useState(false);
  const [principal, setPrincipal] = useState("");
  const [roleId, setRoleId] = useState("");
  const [scopeType, setScopeType] = useState<ScopeType | "">("");
  const [scope, setScope] = useState("");
  const [from, setFrom] = useState(dubaiToday());
  const [to, setTo] = useState("");
  const [history, setHistory] = useState<"IN_SCOPE_PERIODS" | "FULL_HISTORY">("IN_SCOPE_PERIODS");
  const [approval, setApproval] = useState("");
  const [reason, setReason] = useState("");
  const role = roles.find((r) => r._id === roleId);
  const create = useMutation({
    mutationFn: async () => (await api.post("/dpms/security/grants", {
      principal, role: roleId, scope_type: scopeType, scope: scope || undefined, valid_from: from, valid_to: to || undefined,
      history_access: history, history_approval_ref: approval, reason,
    })).data,
    onSuccess: () => { toast.success("Access granted"); setOpen(false); setReason(""); qc.invalidateQueries({ queryKey: ["dpms", "security"] }); },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't grant access")),
  });
  const revoke = useMutation({
    mutationFn: async ({ id, why }: { id: string; why: string }) => (await api.post(`/dpms/security/grants/${id}/revoke`, { reason: why })).data,
    onSuccess: () => { toast.success("Access revoked"); qc.invalidateQueries({ queryKey: ["dpms", "security"] }); },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't revoke")),
  });
  const approve = useMutation({
    mutationFn: async ({ id, note }: { id: string; note: string }) => (await api.post(`/dpms/security/grants/${id}/approve-history`, { note })).data,
    onSuccess: () => { toast.success("Full-history access approved"); qc.invalidateQueries({ queryKey: ["dpms", "security"] }); },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't approve")),
  });
  const rows = (grants.data ?? []).filter((g) => show === "all" || g.status === "active" || g.status === "scheduled");
  return (
    <div className="space-y-6">
      {open && (
        <Card className="border-primary/50">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-base">Grant access</CardTitle>
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)} aria-label="Close"><X className="h-4 w-4" /></Button>
          </CardHeader>
          <CardContent className="grid gap-4 text-sm lg:grid-cols-2">
            <div className="space-y-1"><p className="text-muted-foreground">Person (a Root user)</p><PersonPicker value={principal} onChange={(id) => setPrincipal(id)} /></div>
            <div className="space-y-3">
              <label className="block text-muted-foreground">Role
                <select className={cn(selectClass, "mt-1 w-full")} value={roleId} onChange={(e) => { setRoleId(e.target.value); setScopeType(""); setScope(""); }}>
                  <option value="">Pick a role</option>
                  {roles.filter((r) => r.status === "active").map((r) => <option key={r._id} value={r._id}>{r.name}</option>)}
                </select>
              </label>
              <label className="block text-muted-foreground">Scope
                <select className={cn(selectClass, "mt-1 w-full")} value={scopeType} onChange={(e) => { setScopeType(e.target.value as ScopeType); setScope(""); }} disabled={!role}>
                  <option value="">Pick a scope</option>
                  {role?.scopes.map((s) => <option key={s} value={s}>{SCOPE_LABEL[s]}</option>)}
                </select>
              </label>
              {scopeType && <ScopePicker scopeType={scopeType} value={scope} onChange={setScope} />}
              {scopeType === "TEAM" && <p className="text-xs text-amber-600 dark:text-amber-400">Teams are identified from HRMS team names, not yet verified as stable (DEP-02). The server refuses team grants unless that is allowed.</p>}
            </div>
            <div className="flex flex-wrap gap-3">
              <label className="text-muted-foreground">From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={cn(selectClass, "mt-1 block")} /></label>
              <label className="text-muted-foreground">Until (optional)<input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={cn(selectClass, "mt-1 block")} /></label>
            </div>
            <div className="space-y-2">
              <label className="block text-muted-foreground">History it shows
                <select className={cn(selectClass, "mt-1 w-full")} value={history} onChange={(e) => setHistory(e.target.value as typeof history)}>
                  <option value="IN_SCOPE_PERIODS">Only periods when the person was inside this scope</option>
                  <option value="FULL_HISTORY">Full history of people now in scope (a second administrator must approve)</option>
                </select>
              </label>
              {history === "FULL_HISTORY" && (
                <>
                  <Input placeholder="Why full history is needed" value={approval} onChange={(e) => setApproval(e.target.value)} />
                  <p className="text-xs text-muted-foreground">Until another security administrator (not you, not them) approves it, the grant shows only in-scope periods.</p>
                </>
              )}
            </div>
            <label className="block text-muted-foreground lg:col-span-2">Reason
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Head of Sales from 1 January, approved by HR" className="mt-1" />
            </label>
            <div className="lg:col-span-2">
              <Button onClick={() => create.mutate()} disabled={create.isPending || !principal || !roleId || !scopeType || reason.trim().length < 5}>Grant access</Button>
              <p className="mt-2 text-xs text-muted-foreground">You can't grant yourself, grant outside the scope you manage, or grant permissions you don&apos;t hold there. The server checks each.</p>
            </div>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-2">
          <CardTitle className="text-base">User access</CardTitle>
          <div className="flex items-center gap-2">
            <select className={selectClass} value={show} onChange={(e) => setShow(e.target.value as typeof show)} aria-label="Show">
              <option value="current">Active and upcoming</option>
              <option value="all">Including expired and revoked</option>
            </select>
            <Button size="sm" onClick={() => setOpen(true)}><Plus className="mr-1 h-4 w-4" /> Grant access</Button>
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <QueryState query={grants} what="the grants" retry={() => grants.refetch()} />
          {grants.data && (rows.length === 0 ? <EmptyState title="No access granted yet">Grant a role to a Root user over part of the organization.</EmptyState> : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-3 font-normal">Person</th>
                  <th className="py-2 pr-3 font-normal">Role</th>
                  <th className="py-2 pr-3 font-normal">Scope</th>
                  <th className="py-2 pr-3 font-normal">When</th>
                  <th className="py-2 pr-3 font-normal">Status</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {rows.map((g) => (
                  <tr key={g._id} className="border-b align-top last:border-0">
                    <td className="py-2.5 pr-3">{g.principalEmail}</td>
                    <td className="py-2.5 pr-3">{g.roleName}{g.roleArchived && <span className="text-xs text-muted-foreground"> (archived)</span>}</td>
                    <td className="py-2.5 pr-3"><span className="text-muted-foreground">{SCOPE_LABEL[g.scopeType]}:</span> {g.scopeName}{g.historyAccess === "FULL_HISTORY" && (g.historyApprovedAt
                      ? <Badge variant="outline" className="ml-1" title={`Approved by ${g.historyApprovedByEmail}: ${g.historyApprovalNote}`}>Full history</Badge>
                      : <Badge variant="warning" className="ml-1">Full history: waiting for approval</Badge>)}</td>
                    <td className="py-2.5 pr-3 text-muted-foreground">{day(g.validFrom)} – {g.validTo ? day(g.validTo) : "open"}</td>
                    <td className="py-2.5 pr-3"><Badge variant={GRANT_STATUS[g.status].variant}>{GRANT_STATUS[g.status].label}</Badge>
                      <p className="mt-1 text-xs text-muted-foreground">by {g.grantedByEmail}: {g.reason}</p>
                      {g.revokedAt && <p className="text-xs text-muted-foreground">revoked {day(g.revokedAt)} by {g.revokedByEmail}: {g.revokeReason}</p>}
                    </td>
                    <td className="py-2.5 text-right">
                      {g.historyAccess === "FULL_HISTORY" && !g.historyApprovedAt && !g.revokedAt && g.grantedBy !== me?.principal.adminId && g.principal !== me?.principal.adminId && (
                        <ReasonButton label="Approve history" tone="default" placeholder="Who decided, on what basis" busy={approve.isPending} onConfirm={(note) => approve.mutate({ id: g._id, note })} />
                      )}
                      {(g.status === "active" || g.status === "scheduled") && (
                        <ReasonButton label="Revoke" placeholder={`Why revoke ${g.roleName}?`} busy={revoke.isPending} onConfirm={(why) => revoke.mutate({ id: g._id, why })} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

/* ── Identity links ───────────────────────────────────────────────────────── */

function IdentityTab() {
  const qc = useQueryClient();
  const links = useQuery({ queryKey: ["dpms", "security", "identity-links"], queryFn: () => get<IdentityLink[]>("/security/identity-links") });
  const [principal, setPrincipal] = useState("");
  const [picked, setPicked] = useState<PrincipalRow | undefined>();
  const [q, setQ] = useState("");
  const [employee, setEmployee] = useState("");
  const [reason, setReason] = useState("");
  const people = useQuery({ queryKey: ["dpms", "employees", "pick", q], queryFn: () => get<Page<EmployeeRow>>("/employees", { q, status: "all", limit: "20" }) });
  const verify = useMutation({
    mutationFn: async () => (await api.post("/dpms/security/identity-links", { principal, employee, reason })).data,
    onSuccess: () => { toast.success("Identity link verified"); setReason(""); setPrincipal(""); setPicked(undefined); setEmployee(""); qc.invalidateQueries({ queryKey: ["dpms", "security"] }); },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't verify the link")),
  });
  const remove = useMutation({
    mutationFn: async ({ id, why }: { id: string; why: string }) => (await api.post(`/dpms/security/identity-links/${id}/remove`, { reason: why })).data,
    onSuccess: () => { toast.success("Identity link removed"); qc.invalidateQueries({ queryKey: ["dpms", "security"] }); },
    onError: (e) => toast.error(apiErrorMessage(e, "Couldn't remove the link")),
  });
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Verify who a Root user is in HRMS</CardTitle>
          <p className="text-sm text-muted-foreground">Self access and approvals use this link, never an email alone. It joins the two records by their ids, so a changed or reused email can&apos;t carry it to somebody else: if the Root account&apos;s email changes, the link is suspended until verified again. You can&apos;t verify your own.</p>
        </CardHeader>
        <CardContent className="grid gap-4 text-sm lg:grid-cols-2">
          <div className="space-y-1">
            <p className="text-muted-foreground">Root user</p>
            <PersonPicker value={principal} onChange={(id, p) => { setPrincipal(id); setPicked(p); if (p?.suggested) setEmployee(p.suggested.id); }} />
            {picked && <p className="text-xs text-muted-foreground">{picked.identityNote}</p>}
          </div>
          <div className="space-y-1">
            <p className="text-muted-foreground">HRMS employee</p>
            <Input placeholder="Search employees" value={q} onChange={(e) => setQ(e.target.value)} />
            <select className={cn(selectClass, "w-full")} value={employee} onChange={(e) => setEmployee(e.target.value)}>
              <option value="">Pick an employee</option>
              {picked?.suggested && !people.data?.items.some((p) => p.id === picked.suggested!.id) && <option value={picked.suggested.id}>{picked.suggested.name} · HRMS {picked.suggested.hrmsId} (suggested)</option>}
              {people.data?.items.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.employeeCode} · {p.company?.name ?? ""}</option>)}
            </select>
          </div>
          <label className="block text-muted-foreground lg:col-span-2">How was it checked?
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Confirmed with HR against the employee file" className="mt-1" />
          </label>
          <div className="lg:col-span-2"><Button onClick={() => verify.mutate()} disabled={verify.isPending || !principal || !employee || reason.trim().length < 5}>Verify link</Button></div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Identity links</CardTitle></CardHeader>
        <CardContent className="overflow-x-auto">
          <QueryState query={links} what="the identity links" retry={() => links.refetch()} />
          {links.data && (links.data.length === 0 ? <EmptyState title="No verified links yet">Until a link is verified, nobody has self access or can approve.</EmptyState> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2 pr-3 font-normal">Root user</th><th className="py-2 pr-3 font-normal">HRMS employee</th><th className="py-2 pr-3 font-normal">Status</th><th className="py-2" /></tr></thead>
              <tbody>
                {links.data.map((l) => (
                  <tr key={l._id} className="border-b align-top last:border-0">
                    <td className="py-2.5 pr-3">{l.personEmail}{l.status === "suspended" && <p className="text-xs text-muted-foreground">verified as {l.rootEmailAtVerification}</p>}</td>
                    <td className="py-2.5 pr-3">{l.employeeName} <span className="font-mono text-xs text-muted-foreground">{l.hrmsId}</span></td>
                    <td className="py-2.5 pr-3"><Badge variant={LINK_STATUS[l.status].variant}>{LINK_STATUS[l.status].label}</Badge>
                      <p className="mt-1 text-xs text-muted-foreground">by {l.verifiedByEmail} on {day(l.createdAt)}: {l.reason}</p>
                      {l.removedAt && <p className="text-xs text-muted-foreground">removed {day(l.removedAt)} by {l.removedByEmail}: {l.removeReason}</p>}
                    </td>
                    <td className="py-2.5 text-right">{l.status !== "removed" && <ReasonButton label="Remove" placeholder="Why remove the link?" busy={remove.isPending} onConfirm={(why) => remove.mutate({ id: l._id, why })} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

/* ── Effective access preview ─────────────────────────────────────────────── */

function PreviewTab({ registry }: { registry: Registry }) {
  const [principal, setPrincipal] = useState("");
  const [permission, setPermission] = useState("org.view");
  const [q, setQ] = useState("");
  const [employee, setEmployee] = useState("");
  const [date, setDate] = useState(dubaiToday());
  const people = useQuery({ queryKey: ["dpms", "employees", "pick", q], queryFn: () => get<Page<EmployeeRow>>("/employees", { q, status: "all", limit: "20" }) });
  const eff = useQuery({
    queryKey: ["dpms", "security", "effective", principal, permission, employee, date],
    queryFn: () => get<Effective>("/security/effective", { principal, permission: employee ? permission : undefined, employee: employee || undefined, date }),
    enabled: !!principal,
  });
  const e = eff.data;
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Pick a person</CardTitle></CardHeader>
        <CardContent className="space-y-4 text-sm">
          <PersonPicker value={principal} onChange={(id) => setPrincipal(id)} />
          <div className="space-y-2 rounded-md border p-3">
            <p className="font-medium">Could they reach…</p>
            <select className={cn(selectClass, "w-full")} value={permission} onChange={(ev) => setPermission(ev.target.value)}>
              {registry.permissions.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
            </select>
            <Input placeholder="Search an employee" value={q} onChange={(ev) => setQ(ev.target.value)} />
            <select className={cn(selectClass, "w-full")} value={employee} onChange={(ev) => setEmployee(ev.target.value)}>
              <option value="">Pick an employee</option>
              {people.data?.items.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.company?.name ?? ""}</option>)}
            </select>
            <label className="block text-muted-foreground">On the day<input type="date" value={date} onChange={(ev) => setDate(ev.target.value)} className={cn(selectClass, "mt-1 block")} /></label>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Effective access</CardTitle></CardHeader>
        <CardContent className="space-y-4 text-sm">
          {!principal && <p className="text-muted-foreground">Pick a person to see what they can do, and why.</p>}
          <QueryState query={{ ...eff, isLoading: eff.isLoading && !!principal }} what="their access" />
          {e && (
            <>
              <div>
                <p className="font-medium">{e.person.name} · {e.person.email}</p>
                <p className="text-muted-foreground">{e.identity.employee ? `HRMS employee ${e.identity.employee.hrmsId} (${e.identity.employee.name})` : e.identity.identityNote}. Root role: {e.person.rootRole}.</p>
                {e.note && <p className="mt-1 text-amber-600 dark:text-amber-400">{e.note}</p>}
              </div>
              {e.decision && (
                <div className={cn("flex items-start gap-2 rounded-md border p-3", e.decision.allowed ? "border-emerald-500/40 bg-emerald-500/5" : "border-destructive/40 bg-destructive/5")}>
                  {e.decision.allowed ? <ShieldCheck className="mt-0.5 h-4 w-4 text-emerald-500" /> : <ShieldX className="mt-0.5 h-4 w-4 text-destructive" />}
                  <div><p className="font-medium">{e.decision.allowed ? "Allowed" : "Denied"}</p><p className="text-muted-foreground">{e.decision.reason}{e.decision.via ? ` — through ${e.decision.via}` : ""}</p></div>
                </div>
              )}
              {Object.keys(e.permissions).length === 0 ? <p className="text-muted-foreground">No active grant: they can do nothing in DPMS (deny by default).</p> : (
                <table className="w-full text-sm">
                  <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-1.5 pr-3 font-normal">Permission</th><th className="py-1.5 font-normal">Where, through which role</th></tr></thead>
                  <tbody>
                    {Object.entries(e.permissions).map(([p, where]) => (
                      <tr key={p} className="border-b last:border-0">
                        <td className="py-1.5 pr-3">{registry.permissions.find((x) => x.key === p)?.label ?? p}</td>
                        <td className="py-1.5 text-muted-foreground">{where.map((w) => `${SCOPE_LABEL[w.scopeType]} (${w.role})`).join("; ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/* ── Access history and security audit ────────────────────────────────────── */

function HistoryTab() {
  const audit = useQuery({
    queryKey: ["dpms", "security", "audit"],
    queryFn: async () => {
      const [g, r, s] = await Promise.all(["grant", "role", "security"].map((t) => get<Page<AuditEvent>>("/audit-events", { entity_type: t, limit: "100" })));
      return [...g.items, ...r.items, ...s.items].sort((a, b) => b.at.localeCompare(a.at));
    },
  });
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Access history and security audit</CardTitle>
        <p className="text-sm text-muted-foreground">Every grant, revocation and role change, and every refused privileged attempt (self-grants, escalation, removing the last security administrator). Entries can&apos;t be edited or deleted.</p>
      </CardHeader>
      <CardContent>
        <QueryState query={audit} what="the security history" retry={() => audit.refetch()} />
        {audit.data && (audit.data.length ? <AuditList items={audit.data} /> : <EmptyState title="Nothing yet">Grants and role changes appear here.</EmptyState>)}
      </CardContent>
    </Card>
  );
}
