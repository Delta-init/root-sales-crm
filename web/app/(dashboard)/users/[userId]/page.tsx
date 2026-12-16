"use client";

import { useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, Eye, Loader2, ShieldCheck, ShieldAlert, ShieldOff,
  UserPlus, Trash2, Check, AlertTriangle, PlugZap,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/axios";
import { useAuth } from "@/providers/AuthProvider";
import type { OfficeChoices, PendingTab, ReportTab, PersonDetail, PortalRole, TargetRole, TargetView, TrafficAccess } from "@/lib/types";
import { PENDING_TAB_OPTIONS } from "@/components/pending/access";
import { REPORT_TAB_OPTIONS } from "@/components/portal-reports/access";

/**
 * One person, as every system actually sees them.
 *
 * The list screen answers "who can open what" from this portal's own records.
 * That is what somebody once decided, which is not the same as what is true —
 * a role changed directly in finance, or an account that exists there and was
 * never granted here, are both invisible to it.
 *
 * So this page asks each system instead, puts the answer next to the grant,
 * and names the disagreement where there is one. Everything an administrator
 * can change about a person lives here: which systems they may open, what
 * they are once they arrive, and what that lets them do.
 */

const fmt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—";

/**
 * What somebody is in this portal, as opposed to in any system it fronts.
 *
 * Two different things share the word "role" here and confusing them is easy:
 * this one decides whether they administer the portal, may launch into what
 * they have been granted, or may only read the group report. The roles on the
 * cards below are what they become inside another system once they arrive.
 */
const PORTAL_ROLE_LABEL: Record<PortalRole, string> = {
  root_admin: "Root admin",
  member: "Member",
  viewer: "Viewer",
};

export default function PersonAccessPage() {
  const { userId } = useParams<{ userId: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const { admin, startImpersonation } = useAuth();

  const { data, isLoading } = useQuery({
    queryKey: ["person-access", userId],
    queryFn: async () =>
      (await api.get<{ data: PersonDetail }>(`/access/person/${userId}`)).data.data,
  });

  /*
   * What they are in the portal itself.
   *
   * This used to be a dropdown in a column of the user list, which put the
   * portal's own roles beside the roles people hold in other systems and
   * invited reading them as the same kind of thing. It belongs here, with
   * everything else that is true of one person.
   *
   * The user list is invalidated too: it shows this role, and leaving it
   * stale would have the two screens disagreeing about the same person.
   */
  /*
   * The Lead traffic page, for somebody who is not a root admin: nothing,
   * looking, or also changing the split. A root admin has it all anyway, so
   * theirs is not offered.
   */
  const setTrafficAccess = useMutation({
    mutationFn: async (access: TrafficAccess) =>
      api.patch(`/access/${userId}/traffic`, { access }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["person-access", userId] });
    },
  });

  /*
   * Which Pending tabs they may open (2026-10-24): the CS portal for the CS lead, one sales CRM for its Sales Manager.
   * The whole list is sent each time, so unticking one takes it away. A root admin sees every tab anyway.
   */
  const setPendingAccess = useMutation({
    mutationFn: async (tabs: PendingTab[]) => api.patch(`/access/${userId}/pending`, { tabs }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["person-access", userId] });
    },
  });

  /* Which Reports tabs they may open (2026-10-27) — as Pending's, given apart from them. */
  const setReportAccess = useMutation({
    mutationFn: async (tabs: ReportTab[]) => api.patch(`/access/${userId}/reports`, { tabs }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["person-access", userId] });
    },
  });

  /* The Salespeople page, every CRM, view-only (2026-12-04). */
  const setSalespeopleAccess = useMutation({
    mutationFn: async (on: boolean) => api.patch(`/access/${userId}/salespeople`, { on }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["person-access", userId] });
    },
  });

  const setPortalRole = useMutation({
    mutationFn: async (role: PortalRole) =>
      api.patch(`/access/${userId}/role`, { role }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["person-access", userId] });
      void qc.invalidateQueries({ queryKey: ["access", "people"] });
    },
  });

  /*
   * The office they are kept to (2026-12-16): all of them, or Bangalore only. Kept to Bangalore, every page they
   * were given answers for Bangalore alone — the server decides; this only sets it — and they are given every page
   * Bangalore has, to untick from. Which organization is Bangalore's in finance and in the HRMS is picked beside it.
   */
  const setOffice = useMutation({
    mutationFn: async (v: { office: "all" | "bangalore"; financeOrg?: string; hrmsOrg?: string }) => api.patch(`/access/${userId}/office`, v),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["person-access", userId] });
      void qc.invalidateQueries({ queryKey: ["access", "people"] });
    },
  });
  /* Finance's deep reports — the Report Org — for somebody kept to an office: their office's organization only. */
  const setReportOrg = useMutation({
    mutationFn: async (on: boolean) => api.patch(`/access/${userId}/report-org`, { on }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["person-access", userId] }),
  });
  /* Finance's and the HRMS's organizations, asked only once somebody is (or is being) kept to an office. */
  const keptHere = !!data && !!data.person.office && data.person.office !== "all";
  const choices = useQuery({
    queryKey: ["office-choices"],
    queryFn: async () => (await api.get<{ data: OfficeChoices }>("/access/office-choices")).data.data,
    enabled: keptHere,
    staleTime: 5 * 60_000,
    retry: 1,
  });

  /*
   * Borrow this person's session.
   *
   * One click, the same as from their row on the list. What makes that
   * defensible is not the action being small — it ends in a real session in
   * somebody else's account — but that it is loud and it ends: a banner sits
   * above every screen naming whose account it is, and the session expires by
   * itself in half an hour. A confirmation in front of it would be a step
   * everybody learns to click through without reading.
   */
  const impersonate = useMutation({
    mutationFn: async () =>
      (
        await api.post<{ data: { token: string; expiresInSeconds: number } }>(
          `/access/person/${userId}/impersonate`,
        )
      ).data.data,
    onSuccess: (d) => startImpersonation(d.token, d.expiresInSeconds),
  });

  if (isLoading) {
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }
  if (!data) return <div className="p-6 text-sm text-muted-foreground">No such person.</div>;

  const { person, targets } = data;
  const isSelf = admin?._id === person.id;
  // Kept to an office: only the tabs it allows are offered, and the organization pickers show.
  const kept = !!person.office && person.office !== "all";
  const orgPick = (portal: "finance" | "hrms", id: string) =>
    setOffice.mutate({
      office: "bangalore",
      financeOrg: portal === "finance" ? id : person.officeFinanceOrg ?? "",
      hrmsOrg: portal === "hrms" ? id : person.officeHrmsOrg ?? "",
    });
  /*
   * Offered only where it would actually show something.
   *
   * Not for yourself, which is just the portal; not for another root admin,
   * which the server refuses anyway because it would widen reach rather than
   * reveal a view; and not for a deactivated account, which has nothing to
   * look at. Better to not offer it than to offer a button that explains
   * itself only after being pressed.
   */
  const canImpersonate =
    admin?.role === "root_admin" &&
    !admin?.impersonatedBy &&
    !isSelf &&
    person.role !== "root_admin" &&
    person.status === "active";
  const withAccount = targets.filter((t) => t.account?.inOrganization || t.granted);
  const drifting = targets.filter((t) => t.drift);

  return (
    <div className="space-y-5 p-6">
      <div className="flex items-start gap-3">
        <Button variant="ghost" size="icon" onClick={() => router.push("/users")}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl font-semibold">{person.name}</h1>
          <p className="truncate text-sm text-muted-foreground">{person.email}</p>
        </div>
        <div className="flex items-center gap-2">
          {canImpersonate && (
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              title={`Open the portal as ${person.email} for thirty minutes`}
              disabled={impersonate.isPending}
              onClick={() => impersonate.mutate()}
            >
              {impersonate.isPending
                ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                : <Eye className="h-3.5 w-3.5" />}
              View as
            </Button>
          )}
          <Badge variant={person.status === "active" ? "default" : "secondary"}>
            {person.status}
          </Badge>
          {/*
            Nobody changes their own, deliberately: a root admin who makes
            themselves a viewer by accident has locked themselves out of the
            screen that would put it back.
          */}
          {isSelf ? (
            <div className="text-right">
              <Badge variant="outline">{PORTAL_ROLE_LABEL[person.role as PortalRole] ?? person.role}</Badge>
              <p className="pt-0.5 text-[10px] text-muted-foreground">Your own</p>
            </div>
          ) : (
            <label className="flex items-center gap-1.5">
              <span className="text-xs text-muted-foreground">In the portal</span>
              <select
                value={person.role}
                disabled={setPortalRole.isPending}
                onChange={(e) => setPortalRole.mutate(e.target.value as PortalRole)}
                className="h-8 rounded-md border border-border bg-background px-2 text-xs disabled:opacity-50"
              >
                {(Object.keys(PORTAL_ROLE_LABEL) as PortalRole[]).map((r) => (
                  <option key={r} value={r} disabled={kept && r === "root_admin"}>{PORTAL_ROLE_LABEL[r]}{kept && r === "root_admin" ? " — set All offices first" : ""}</option>
                ))}
              </select>
            </label>
          )}
          {person.role !== "root_admin" && !kept && (
            <label className="flex items-center gap-1.5">
              <span className="text-xs text-muted-foreground">Lead traffic</span>
              <select
                value={person.trafficAccess ?? "none"}
                disabled={setTrafficAccess.isPending}
                onChange={(e) => setTrafficAccess.mutate(e.target.value as TrafficAccess)}
                className="h-8 rounded-md border border-border bg-background px-2 text-xs disabled:opacity-50"
                title="What they may do on Sales → Lead traffic"
              >
                <option value="none">No access</option>
                <option value="view">View</option>
                <option value="manage">Manage</option>
              </select>
            </label>
          )}
          {person.role !== "root_admin" && (
            <label className="flex items-center gap-1.5">
              <span className="text-xs text-muted-foreground">Salespeople</span>
              <select
                value={person.salespeopleAccess ? "on" : "off"}
                disabled={setSalespeopleAccess.isPending}
                onChange={(e) => setSalespeopleAccess.mutate(e.target.value === "on")}
                className="h-8 rounded-md border border-border bg-background px-2 text-xs disabled:opacity-50"
                title={kept ? "Whether they may open Sales → Salespeople (the Banglore CRM only, view-only)" : "Whether they may open Sales → Salespeople (every CRM, view-only)"}
              >
                <option value="off">No access</option>
                <option value="on">{kept ? "View Banglore CRM" : "View all CRMs"}</option>
              </select>
            </label>
          )}
        </div>
      </div>

      {person.role !== "root_admin" && (
        <Card data-testid="office-card">
          <CardContent className="space-y-3 p-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">Office</p>
                <p className="text-xs text-muted-foreground">
                  {kept
                    ? "Sees Bangalore only, on every page they are given. Pages that cannot be cut to Bangalore stay closed."
                    : "Sees every office on the pages they are given."}
                </p>
              </div>
              <div className="flex gap-1.5" role="group" aria-label="Office">
                <Button
                  size="sm" variant={kept ? "outline" : "default"} disabled={setOffice.isPending}
                  onClick={() => {
                    if (kept && confirm(`Let ${person.name} see every office?\n\nTheir Finance, HRMS, CS portal, Students and Salespeople ticks are taken off, so nothing opens wider by itself. Tick again what they should see.`)) setOffice.mutate({ office: "all" });
                  }}
                >
                  All offices
                </Button>
                <Button
                  size="sm" variant={kept ? "default" : "outline"} disabled={setOffice.isPending}
                  onClick={() => {
                    if (!kept && confirm(`Keep ${person.name} to Bangalore only?\n\nThey are given every Bangalore page (untick any they should not have). What they hold for other offices, and Lead traffic, is taken away.`)) setOffice.mutate({ office: "bangalore" });
                  }}
                >
                  Bangalore only
                </Button>
              </div>
            </div>
            {kept && (
              <div className="grid gap-3 sm:grid-cols-2">
                {([
                  ["finance", "Bangalore in finance", person.officeFinanceOrg ?? "", "Finance"],
                  ["hrms", "Bangalore in HRMS", person.officeHrmsOrg ?? "", "HRMS"],
                ] as const).map(([portal, label, value, name]) => {
                  const list = choices.data?.[portal].organizations ?? [];
                  const trouble = choices.data?.[portal].error ?? "";
                  return (
                    <label key={portal} className="block space-y-1">
                      <span className="text-xs text-muted-foreground">{label}</span>
                      <select
                        value={value}
                        disabled={setOffice.isPending || choices.isLoading}
                        onChange={(e) => orgPick(portal, e.target.value)}
                        className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm disabled:opacity-50"
                        aria-label={label}
                      >
                        <option value="">{choices.isLoading ? "Loading…" : `Not chosen — ${name} stays closed`}</option>
                        {value && !list.some((o) => o.id === value) && <option value={value}>Chosen — its name could not be read</option>}
                        {list.map((o) => <option key={o.id} value={o.id}>{o.name}{o.currency ? ` (${o.currency})` : ""}</option>)}
                      </select>
                      {!value && !choices.isLoading && !trouble && <p className="text-xs text-amber-500">Pick Bangalore&apos;s organization — until then {name} stays closed for them.</p>}
                      {trouble && <p className="text-xs text-destructive">{name}&apos;s organizations could not be read: {trouble}</p>}
                    </label>
                  );
                })}
              </div>
            )}
            {kept && person.officeTabs?.reportOrg && (
              <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border px-3 py-2.5">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 accent-primary"
                  checked={person.reportOrgAccess === true}
                  disabled={setReportOrg.isPending}
                  onChange={(e) => setReportOrg.mutate(e.target.checked)}
                />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">Finance deep reports (Report Org)</span>
                  <span className="block text-xs text-muted-foreground">
                    Revenue, expenses, profit and loss, payroll, commission, bank and controls — Bangalore&apos;s organization only.
                    {!person.officeFinanceOrg ? " Stays closed until Bangalore's finance organization is picked above." : ""}
                  </span>
                </span>
              </label>
            )}
            {setReportOrg.isError && <p className="text-xs text-destructive">Could not save — try again.</p>}
            {choices.isError && kept && <p className="text-xs text-destructive">The organizations could not be read — try again.</p>}
            {setOffice.isError && <p className="text-xs text-destructive">Could not save — try again.</p>}
          </CardContent>
        </Card>
      )}

      {person.role !== "root_admin" && (
        <Card>
          <CardContent className="space-y-2 p-4">
            <div>
              <p className="text-sm font-medium">Pending access</p>
              <p className="text-xs text-muted-foreground">
                {kept
                  ? "The Pending tabs they may open, each for Bangalore only. The other tabs cannot be cut to one office, so they are not offered."
                  : "The Pending tabs they may open. Nothing ticked: no Pending at all. All portals stays with root admins."}
              </p>
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {PENDING_TAB_OPTIONS.filter((o) => !kept || (person.officeTabs?.pending ?? []).includes(o.tab)).map((o) => {
                const mine = person.pendingAccess ?? [];
                const on = mine.includes(o.tab);
                return (
                  <label key={o.tab} className="flex items-center gap-1.5 text-sm">
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={setPendingAccess.isPending}
                      onChange={() => setPendingAccess.mutate(on ? mine.filter((t) => t !== o.tab) : [...mine, o.tab])}
                      className="h-4 w-4 accent-[hsl(var(--primary))] disabled:opacity-50"
                    />
                    {o.label}
                  </label>
                );
              })}
            </div>
            {setPendingAccess.isError && <p className="text-xs text-destructive">Could not save — try again.</p>}
          </CardContent>
        </Card>
      )}

      {person.role !== "root_admin" && (
        <Card>
          <CardContent className="space-y-2 p-4">
            <div>
              <p className="text-sm font-medium">Reports access</p>
              <p className="text-xs text-muted-foreground">
                {kept
                  ? "The Reports tabs they may open, each for Bangalore only. The other tabs cannot be cut to one office, so they are not offered."
                  : "The Reports tabs they may open. Nothing ticked: no Reports at all. Given apart from Pending."}
              </p>
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {REPORT_TAB_OPTIONS.filter((o) => !kept || (person.officeTabs?.reports ?? []).includes(o.tab)).map((o) => {
                const mine = person.reportAccess ?? [];
                const on = mine.includes(o.tab);
                return (
                  <label key={o.tab} className="flex items-center gap-1.5 text-sm">
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={setReportAccess.isPending}
                      onChange={() => setReportAccess.mutate(on ? mine.filter((t) => t !== o.tab) : [...mine, o.tab])}
                      className="h-4 w-4 accent-[hsl(var(--primary))] disabled:opacity-50"
                    />
                    {o.label}
                  </label>
                );
              })}
            </div>
            {setReportAccess.isError && <p className="text-xs text-destructive">Could not save — try again.</p>}
          </CardContent>
        </Card>
      )}

      {/*
        The disagreements first, and only when there are any.
        Somebody opening this page to check one thing should not have to read
        eight cards to find the one that is wrong.
      */}
      {drifting.length > 0 && (
        <Card className="border-amber-500/40 bg-amber-500/5">
          <CardContent className="space-y-1.5 p-4">
            <p className="flex items-center gap-1.5 text-sm font-medium text-amber-400">
              <AlertTriangle className="h-4 w-4" />
              {drifting.length === 1
                ? "One system does not match this portal's record"
                : `${drifting.length} systems do not match this portal's records`}
            </p>
            {drifting.map((t) => (
              <p key={t.target} className="text-xs text-muted-foreground">
                <span className="text-foreground">{t.targetName}:</span> {t.drift}
              </p>
            ))}
          </CardContent>
        </Card>
      )}

      <p className="text-xs text-muted-foreground">
        {withAccount.length === 0
          ? "They cannot open anything yet."
          : `They can open ${withAccount.length} of the ${targets.length} systems the portal knows about.`}
      </p>

      <div className="space-y-3">
        {targets.map((t) => (
          <TargetCard key={t.target} view={t} userId={userId} personName={person.name}
            onChanged={() => qc.invalidateQueries({ queryKey: ["person-access", userId] })} />
        ))}
      </div>
    </div>
  );
}

/**
 * One system, and everything that can be done about it from here.
 *
 * Kept as one card per system rather than a table: each one carries a role,
 * what that role permits, whether the account exists, and up to three actions,
 * and a row wide enough for all of that is a row nobody can read.
 */
function TargetCard({
  view, userId, personName, onChanged,
}: {
  view: TargetView; userId: string; personName: string; onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [role, setRole] = useState(view.account?.roleKey ?? view.roleInTarget ?? "");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const say = (e: unknown, fallback: string) =>
    setErr((e as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback);

  /* The roles that system has — asked only when somebody opens the editor. */
  const roleList = useQuery({
    queryKey: ["target-roles", view.target],
    enabled: editing,
    retry: false,
    staleTime: 60_000,
    queryFn: async () =>
      (await api.get<{ data: { roles: TargetRole[] } }>(`/access/targets/${view.target}/roles`))
        .data.data.roles,
  });
  const roles = roleList.data ?? [];
  const chosen = roles.find((r) => r.key === role);

  /*
   * Changing the role in that system, not just the note here.
   *
   * The old screen could only edit the portal's own record, so an
   * administrator could "change" somebody's finance role and finance would
   * carry on exactly as before.
   */
  const changeRole = useMutation({
    mutationFn: async () =>
      (await api.patch<{ message: string }>(`/access/${userId}/${view.target}/role`, {
        roleInTarget: role.trim(),
      })).data,
    onSuccess: (d) => { setErr(""); setMsg(d.message); setEditing(false); onChanged(); },
    onError: (e) => { setMsg(""); say(e, "That role could not be changed"); },
  });

  const provision = useMutation({
    mutationFn: async () =>
      (await api.post<{ message: string }>("/access/provision", {
        userId, target: view.target, roleInTarget: role.trim() || view.roleInTarget,
      })).data,
    onSuccess: (d) => { setErr(""); setMsg(d.message); onChanged(); },
    onError: (e) => { setMsg(""); say(e, "The account could not be created"); },
  });

  const revoke = useMutation({
    mutationFn: async () => api.delete(`/access/${userId}/${view.target}`),
    onSuccess: () => { setErr(""); setMsg(""); onChanged(); },
    onError: (e) => say(e, "That could not be revoked"),
  });

  const grant = useMutation({
    mutationFn: async () =>
      api.post("/access/grant", { userId, target: view.target, roleInTarget: role.trim() }),
    onSuccess: () => { setErr(""); setMsg(""); setEditing(false); onChanged(); },
    onError: (e) => say(e, "That could not be granted"),
  });

  const acct = view.account;
  const live = acct?.inOrganization;

  return (
    <Card className={view.drift ? "border-amber-500/40" : undefined}>
      <CardContent className="space-y-3 p-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <p className="truncate font-medium">{view.targetName}</p>
              <Badge variant="outline" className="text-[10px]">{view.kind}</Badge>
            </div>

            {/* The state, in one line, from whichever source can actually answer. */}
            {view.unreachable ? (
              <p className="flex items-center gap-1.5 pt-1 text-xs text-muted-foreground">
                <PlugZap className="h-3.5 w-3.5" />
                Could not be asked — {view.unreachable}
              </p>
            ) : live ? (
              <p className="flex items-center gap-1.5 pt-1 text-xs text-emerald-400">
                <ShieldCheck className="h-3.5 w-3.5" />
                {acct!.roleName ?? acct!.roleKey}
                {acct!.membershipStatus && acct!.membershipStatus !== "active" &&
                  ` — ${acct!.membershipStatus} there`}
                <span className="text-muted-foreground">· last signed in {fmt(acct!.lastLoginAt)}</span>
              </p>
            ) : view.granted ? (
              <p className="flex items-center gap-1.5 pt-1 text-xs text-amber-400">
                <ShieldAlert className="h-3.5 w-3.5" />
                Granted as {view.roleInTarget}, but no account exists there yet
              </p>
            ) : (
              <p className="flex items-center gap-1.5 pt-1 text-xs text-muted-foreground">
                <ShieldOff className="h-3.5 w-3.5" />
                No access
              </p>
            )}

            {view.granted && (
              <p className="pt-0.5 text-[11px] text-muted-foreground">
                Granted {fmt(view.grantedAt)}
              </p>
            )}
          </div>

          {!view.unreachable && (
            <div className="flex shrink-0 gap-1.5">
              <Button variant="outline" size="sm" onClick={() => { setEditing((v) => !v); setMsg(""); setErr(""); }}>
                {live ? "Change role" : view.granted ? "Set role" : "Give access"}
              </Button>
              {view.granted && (
                <Button
                  variant="ghost" size="icon"
                  title="Revoke this portal's grant"
                  disabled={revoke.isPending}
                  onClick={() => revoke.mutate()}
                >
                  {revoke.isPending
                    ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    : <Trash2 className="h-3.5 w-3.5" />}
                </Button>
              )}
            </div>
          )}
        </div>

        {/* What they can currently do there, from the system itself. */}
        {live && acct!.permissions.length > 0 && !editing && (
          <p className="text-[11px] text-muted-foreground">
            Lets them: {acct!.permissions.slice(0, 8).join(", ")}
            {acct!.permissions.length > 8 && ` and ${acct!.permissions.length - 8} more`}
          </p>
        )}

        {editing && (
          <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
            {roleList.isLoading ? (
              <Skeleton className="h-9 w-full" />
            ) : roles.length > 0 ? (
              <select
                value={role}
                onChange={(e) => setRole(e.target.value)}
                className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
              >
                <option value="">Choose a role…</option>
                {roles.map((r) => (
                  <option key={r.key} value={r.key}>{r.name}</option>
                ))}
              </select>
            ) : (
              <input
                value={role}
                onChange={(e) => setRole(e.target.value)}
                placeholder="Their role there"
                className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
              />
            )}

            {chosen && (
              <div className="text-[11px] text-muted-foreground">
                {chosen.description && <p>{chosen.description}</p>}
                <p>
                  {chosen.permissions.length
                    ? `Lets them: ${chosen.permissions.slice(0, 8).join(", ")}${
                        chosen.permissions.length > 8 ? ` and ${chosen.permissions.length - 8} more` : ""
                      }`
                    : "No permissions listed."}
                </p>
              </div>
            )}

            <div className="flex flex-wrap gap-2 pt-0.5">
              {live ? (
                <Button
                  size="sm" className="gap-1.5"
                  disabled={!role.trim() || role === acct!.roleKey || changeRole.isPending}
                  onClick={() => changeRole.mutate()}
                >
                  {changeRole.isPending
                    ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    : <Check className="h-3.5 w-3.5" />}
                  Change it in {view.targetName}
                </Button>
              ) : (
                <>
                  {!view.granted && (
                    <Button size="sm" disabled={!role.trim() || grant.isPending}
                      onClick={() => grant.mutate()} className="gap-1.5">
                      {grant.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Give access
                    </Button>
                  )}
                  {/* Creating the account is its own act, and says so. A grant
                      decides where somebody may go; this makes them exist in a
                      production system. */}
                  <Button
                    size="sm" variant="outline" className="gap-1.5"
                    disabled={!role.trim() || provision.isPending}
                    onClick={() => provision.mutate()}
                  >
                    {provision.isPending
                      ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      : <UserPlus className="h-3.5 w-3.5" />}
                    Create their account there
                  </Button>
                </>
              )}
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
            </div>

            <p className="text-[11px] text-muted-foreground">
              {live
                ? `This changes what ${personName} is inside ${view.targetName}, not just what this portal records.`
                : `${view.targetName} will not create an account on its own — they need one before they can sign in.`}
            </p>
          </div>
        )}

        {msg && <p className="text-xs text-emerald-400">{msg}</p>}
        {err && <p className="text-xs text-red-400">{err}</p>}
      </CardContent>
    </Card>
  );
}
