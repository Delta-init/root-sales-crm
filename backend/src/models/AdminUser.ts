import mongoose, { Schema } from "mongoose";
import bcrypt from "bcryptjs";
import { PENDING_TABS, REPORT_TABS, type IAdminUser } from "../types/index.js";
import { OFFICES } from "../lib/office.js";

const adminUserSchema = new Schema<IAdminUser>(
  {
    name: {
      type: String,
      required: [true, "Name is required"],
      trim: true,
      maxlength: [100, "Name cannot exceed 100 characters"],
    },
    email: {
      type: String,
      required: [true, "Email is required"],
      unique: true,
      trim: true,
      lowercase: true,
      match: [/^\S+@\S+\.\S+$/, "Please provide a valid email"],
    },
    password: {
      type: String,
      required: [true, "Password is required"],
      minlength: [8, "Password must be at least 8 characters"],
      select: false,
    },
    /*
     * root_admin launches into anything and administers the portal.
     * member launches into whatever their access rows allow, and nothing else.
     * viewer reads the group report and opens nothing.
     *
     * The default stays `viewer`, which is the least a new row can be. A
     * default of `member` would mean an account created carelessly could open
     * systems, and the safe default is the one that opens none.
     */
    role: {
      type: String,
      enum: ["root_admin", "member", "viewer"],
      default: "viewer",
    },
    status: {
      type: String,
      enum: ["active", "inactive"],
      default: "active",
    },
    /*
     * Lead traffic, for somebody who is not a root admin.
     *
     * A separate grant rather than a role, because it is about one page and
     * not about which systems a person may open: a team leader can watch where
     * the sheet's leads went without being able to hand out reach anywhere.
     * `none` by default, like every other door here.
     */
    trafficAccess: {
      type: String,
      enum: ["none", "view", "manage"],
      default: "none",
    },
    /*
     * Pending tabs, for somebody who is not a root admin (2026-10-24) — the CS portal for the CS lead, one sales
     * CRM for its Sales Manager. A grant per tab like Lead traffic's, none by default.
     */
    pendingAccess: {
      type: [{ type: String, enum: PENDING_TABS }],
      default: [],
    },
    /* Reports tabs, the same way (2026-10-27): given apart from Pending's — none by default. */
    reportAccess: {
      type: [{ type: String, enum: REPORT_TABS }],
      default: [],
    },
    /*
     * The Salespeople page, for somebody who is not a root admin (2026-12-04): every CRM's salespeople, view-only —
     * a Sales Manager may look across all the CRMs. Off by default, like every other door here.
     */
    salespeopleAccess: { type: Boolean, default: false },
    /*
     * The office they are kept to (2026-12-16) — "all" for nobody's. Kept to Bangalore, every page they were given
     * answers for Bangalore alone and the ones that cannot be cut to it stay closed (lib/office.ts). Their office's
     * organization in finance and in the HRMS is kept beside it by id; none picked, that page refuses rather than
     * showing another organization's. Not for a root admin, who sees every office.
     */
    office: { type: String, enum: OFFICES, default: "all" },
    officeFinanceOrg: { type: String, default: "", trim: true },
    officeHrmsOrg: { type: String, default: "", trim: true },
    /*
     * Finance's deep reports — the Report Org (2026-12-16) — for somebody kept to an office: their office's finance
     * organization and no other, on every report. It means nothing for anybody kept to no office (the Report Org
     * stays a root admin's), and is taken off when they are let out of theirs. Off by default.
     */
    reportOrgAccess: { type: Boolean, default: false },
    lastLoginAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false }
);

adminUserSchema.pre("save", async function (next) {
  if (!this.isModified("password")) return next();
  const salt = await bcrypt.genSalt(12);
  this.password = await bcrypt.hash(this.password, salt);
  next();
});

adminUserSchema.methods.comparePassword = async function (
  candidate: string
): Promise<boolean> {
  return bcrypt.compare(candidate, this.password);
};

adminUserSchema.set("toJSON", {
  transform: (_doc, ret) => {
    delete (ret as Partial<IAdminUser>).password;
    return ret;
  },
});

export const AdminUser = mongoose.model<IAdminUser>("AdminUser", adminUserSchema);
