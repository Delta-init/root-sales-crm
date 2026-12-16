import { randomBytes } from "node:crypto";
import { AdminUser } from "../models/AdminUser.js";

/*
 * Somebody added to the portal by hand (2026-12-16) — for people HRMS does not have, which the import cannot reach.
 *
 * The same account the import makes: a long random password shown once and stored only as a hash. Member or viewer
 * only — making somebody a root admin stays a separate, deliberate change on their row.
 */
export const CREATABLE_ROLES = ["member", "viewer"] as const;
export type CreatableRole = (typeof CREATABLE_ROLES)[number];

const fail = (message: string, statusCode: number) => Object.assign(new Error(message), { statusCode });

export const personService = {
  async create(input: { name?: unknown; email?: unknown; role?: unknown; status?: unknown }) {
    const name = String(input.name ?? "").trim();
    const email = String(input.email ?? "").trim().toLowerCase();
    const role = String(input.role ?? "member") as CreatableRole;
    const status = String(input.status ?? "active");

    if (!name) throw fail("Name is required", 400);
    if (name.length > 100) throw fail("Name cannot exceed 100 characters", 400);
    if (!/^\S+@\S+\.\S+$/.test(email)) throw fail("Enter a valid email", 400);
    if (!CREATABLE_ROLES.includes(role)) throw fail("Role must be member or viewer", 400);
    if (status !== "active" && status !== "inactive") throw fail("Status must be active or inactive", 400);

    if (await AdminUser.exists({ email })) throw fail("Somebody with this email is already in the portal", 409);

    const password = `Dl-${randomBytes(9).toString("base64url")}`;
    try {
      const user = await AdminUser.create({ name, email, password, role, status });
      return { id: String(user._id), name: user.name, email: user.email, role: user.role, status: user.status, password };
    } catch (err) {
      // Two admins adding the same address at once: the unique index catches the second.
      if ((err as { code?: number }).code === 11000) throw fail("Somebody with this email is already in the portal", 409);
      throw err;
    }
  },
};
