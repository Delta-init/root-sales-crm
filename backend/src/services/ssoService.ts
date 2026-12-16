import { randomBytes } from "node:crypto";
import { SsoToken } from "../models/SsoToken.js";
import { orgService } from "./orgService.js";
import type { JwtPayload, OrgCode } from "../types/index.js";
import { targetConfig, missingFor, rootAdminRoleFor } from "../config/targets.js";

/** Deliberately short. The token is only in flight for one redirect. */
const TOKEN_TTL_MS = 60_000;

const httpError = (message: string, statusCode: number) =>
  Object.assign(new Error(message), { statusCode });


interface TargetAccount {
  exists: boolean;
  inOrganization: boolean;
  status: string;
  membershipStatus: string | null;
}

export interface LaunchResult {
  url: string;
  org: { code: OrgCode; name: string };
  expiresInSeconds: number;
  /** Set when this launch created the person's account in the target first. */
  provisioned?: { role: string; detail: string };
}

export const ssoService = {
  /**
   * Mint a handoff token and build the URL that lands somebody inside a system.
   *
   * The system is not handed the token here. It calls back to `verify` once
   * the browser arrives, which keeps the portal's identity off the wire except
   * over the system's own outbound request.
   */
  async launch(admin: JwtPayload, orgCode: string, ip: string): Promise<LaunchResult> {
    const org = await orgService.getWithSecrets(orgCode);
    if (!org) throw httpError(`Unknown organisation: ${orgCode}`, 404);
    if (!org.isActive) throw httpError(`${org.name} is not active`, 409);

    /*
     * Everybody arrives as themselves, root admins included (2026-12-16).
     *
     * Root admins used to arrive as each system's shared service account
     * ({CODE}_SERVICE_EMAIL), so every record they touched in a CRM or in
     * finance said "Root Admin" and only this portal's audit log knew who it
     * had been. Now the system sees the real person, under their own account
     * and that account's own role.
     *
     * The name is read from the record rather than carried in the token: a
     * session minted before somebody was renamed would otherwise walk into
     * another system under the old one, and the status check is the same gate
     * a password login applies — deactivating somebody has to lock every door,
     * not only the one with the password on it.
     */
    const isRootAdmin = admin.role === "root_admin";
    const { AdminUser } = await import("../models/AdminUser.js");
    const user = await AdminUser.findById(admin.adminId).select("name status");
    if (!user) throw httpError("Your account no longer exists", 401);
    if (user.status !== "active") throw httpError("Your account has been deactivated", 403);
    const subjectName = user.name || admin.email;

    /*
     * A viewer opens nothing, whatever accounts they happen to hold.
     *
     * Checked before anything is asked of the target, because this is a
     * decision about the role somebody was given here, not about what exists
     * elsewhere. Their definition is the group report and no doors.
     */
    if (admin.role === "viewer") {
      throw httpError("Your account can read the group report but cannot open these systems", 403);
    }

    /*
     * The target is asked whether this person has an account, and the answer
     * is taken live — an authorization decision, so an account removed a
     * minute ago has to close the door on the next click rather than the next
     * refresh. A target that cannot answer refuses the launch: not knowing is
     * not the same as yes.
     */
    const { resolveTarget, callTarget } = await import("../lib/targetClient.js");
    const target = await resolveTarget(org.code);
    const params = new URLSearchParams({ email: admin.email });
    if (target.remoteOrgId) params.set("remoteOrgId", target.remoteOrgId);
    const account = await callTarget<TargetAccount>(target, `/user?${params.toString()}`, {
      method: "GET",
      verb: "confirm your account",
    });

    let provisioned: LaunchResult["provisioned"];
    if (!account.exists || !account.inOrganization) {
      if (!isRootAdmin) {
        throw httpError(`You do not have an account in ${org.name}`, 403);
      }
      /*
       * A root admin with no account there is given one, as that system's top
       * role, at the moment they first open it.
       *
       * This is the portal's own provisioning call — the same authenticated
       * service request the Users screen makes — made because a root admin,
       * signed in here, asked to go in. It is not the target creating accounts
       * because a token arrived, which stays refused: that would let anybody
       * who could spoof the portal mint Super Admins.
       *
       * An account that already exists is never touched. Somebody who is a BDE
       * in a CRM and a root admin here goes in as the BDE; raising them is a
       * deliberate change on the Users screen, not a side effect of a click.
       */
      const role = rootAdminRoleFor(org.code);
      const made = await callTarget<{ created: boolean; userId: string; detail: string }>(
        target,
        "/provision-user",
        {
          method: "POST",
          verb: "create your account",
          body: {
            email: admin.email,
            name: subjectName,
            role,
            remoteOrgId: target.remoteOrgId || undefined,
          },
        },
      );
      provisioned = { role, detail: made.detail };
    } else {
      /*
       * Refused here as well as there. The target's own sign-in would reject
       * a deactivated account anyway, but after the redirect, as an error on a
       * screen they did not expect to see. A root admin is refused too: an
       * account somebody switched off in that system was switched off on
       * purpose, and the portal does not switch it back on.
       */
      const standing = account.membershipStatus ?? account.status;
      if (standing && standing !== "active") {
        throw httpError(`Your account in ${org.name} is ${standing}`, 403);
      }
    }

    const missing = missingFor(org.code, ["appUrl"]);
    if (missing.length) {
      throw httpError(`${org.name} is not configured on this server — set ${missing[0]}`, 503);
    }
    const cfg = targetConfig(org.code);

    const token = randomBytes(32).toString("hex");
    await SsoToken.create({
      token,
      admin: admin.adminId,
      adminEmail: admin.email,
      org: org.code,
      subjectEmail: admin.email,
      subjectName,
      expiresAt: new Date(Date.now() + TOKEN_TTL_MS),
      issuedToIp: ip,
      /*
       * Kept because `admin` above is no longer enough to answer who did this.
       * Under impersonation that field is the account being looked at, which
       * is true and insufficient: the system on the other side will record the
       * subject and nothing else, so this row is the only place the real hand
       * is written down.
       */
      impersonatedByEmail: admin.impersonatedBy?.email ?? "",
    });

    const base = cfg.appUrl.replace(/\/+$/, "");
    return {
      url: `${base}/sso?token=${token}`,
      org: { code: org.code as OrgCode, name: org.name },
      expiresInSeconds: TOKEN_TTL_MS / 1000,
      ...(provisioned ? { provisioned } : {}),
    };
  },


  /**
   * Redeem a handoff token. Called by the CRM backend, not the browser.
   *
   * The find-and-mark is a single atomic update filtered on `usedAt: null`, so
   * two simultaneous redemptions cannot both succeed — a read-then-write would
   * let a leaked token be replayed inside the race window.
   */
  async verify(token: string) {
    if (!token) throw httpError("token is required", 400);

    const record = await SsoToken.findOneAndUpdate(
      { token, usedAt: null, expiresAt: { $gt: new Date() } },
      { $set: { usedAt: new Date() } },
      { new: true }
    );

    // One message for expired, already-spent and never-existed. Distinguishing
    // them would tell an attacker holding a stale token which case they hit.
    if (!record) throw httpError("Invalid or expired SSO token", 401);

    return {
      id: record.admin.toString(),
      email: record.subjectEmail,
      name: record.subjectName,
      role: "Super Admin",
    };
  },
};
