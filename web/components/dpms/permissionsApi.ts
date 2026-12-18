/* What the Permissions screens read and send (DPMS Task 03). Every decision is the server's. */

export type ScopeType = "SELF" | "EMPLOYEE" | "TEAM" | "DEPARTMENT" | "COMPANY" | "GROUP";

export interface PermissionDef { key: string; label: string; module: string; live: boolean; scopes: ScopeType[] }

export interface Registry {
  permissions: PermissionDef[];
  scopes: ScopeType[];
  templates: { key: string; name: string }[];
}

export interface Role {
  _id: string;
  key: string;
  name: string;
  description: string;
  permissions: string[];
  scopes: ScopeType[];
  template: boolean;
  status: "active" | "archived";
  revision: number;
  activeGrants: number;
  updatedByEmail: string;
  updatedAt: string;
}

export interface Grant {
  _id: string;
  principal: string;
  principalEmail: string;
  role: string;
  roleKey: string;
  roleName: string;
  roleArchived: boolean;
  scopeType: ScopeType;
  scope: string | null;
  scopeName: string;
  validFrom: string;
  validTo: string | null;
  historyAccess: "IN_SCOPE_PERIODS" | "FULL_HISTORY";
  historyApprovalRef: string;
  historyApprovedAt: string | null;
  historyApprovedByEmail: string;
  historyApprovalNote: string;
  grantedBy: string | null;
  reason: string;
  grantedByEmail: string;
  createdAt: string;
  revokedAt: string | null;
  revokedByEmail: string;
  revokeReason: string;
  status: "active" | "scheduled" | "expired" | "revoked";
}

export interface PrincipalRow {
  id: string;
  name: string;
  email: string;
  rootRole: string;
  employee: { id: string; hrmsId: string; name: string } | null;
  suggested: { id: string; hrmsId: string; name: string } | null;
  linkId: string | null;
  identityNote: string;
}

export interface IdentityLink {
  _id: string;
  adminUser: string;
  employee: string;
  hrmsId: string;
  personEmail: string;
  employeeName: string;
  rootEmailAtVerification: string;
  verifiedByEmail: string;
  reason: string;
  createdAt: string;
  removedAt: string | null;
  removedByEmail: string;
  removeReason: string;
  status: "verified" | "suspended" | "removed";
}

export const LINK_STATUS: Record<IdentityLink["status"], { label: string; variant: "success" | "warning" | "secondary" }> = {
  verified: { label: "Verified", variant: "success" },
  suspended: { label: "Suspended: Root email changed", variant: "warning" },
  removed: { label: "Removed", variant: "secondary" },
};

export interface Effective {
  person: { id: string; name: string; email: string; rootRole: string; status: string };
  identity: { employee: { id: string; hrmsId: string; name: string } | null; identityNote: string };
  mode: "root_only" | "grants";
  note: string | null;
  grants: { grantId: string; roleName: string; scopeType: ScopeType; scope: string | null; validFrom: string; validTo: string | null; historyAccess: string; permissions: string[] }[];
  permissions: Record<string, { scopeType: ScopeType; scope: string | null; role: string }[]>;
  decision: { allowed: boolean; via: string | null; reason: string } | null;
}

export const SCOPE_LABEL: Record<ScopeType, string> = {
  SELF: "Self", EMPLOYEE: "Assigned employee", TEAM: "Assigned team", DEPARTMENT: "Assigned department", COMPANY: "Assigned company", GROUP: "Authorized group",
};

export const GRANT_STATUS: Record<Grant["status"], { label: string; variant: "success" | "secondary" | "outline" | "warning" }> = {
  active: { label: "Active", variant: "success" },
  scheduled: { label: "Starts later", variant: "outline" },
  expired: { label: "Expired", variant: "secondary" },
  revoked: { label: "Revoked", variant: "warning" },
};
