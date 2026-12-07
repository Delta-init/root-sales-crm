import mongoose, { Schema, type Types } from "mongoose";

/*
 * A Pocket user said by hand to be somebody in our portals (2026-12-07) — for a Pocket account whose address no portal
 * knows (a shared front-desk Pocket, a personal address), or one found in the wrong place. Read before any lookup by
 * address, so it always wins; deleting it puts the address lookup back.
 *
 * `portal` is a portal's code as Root's registry has it (delta, draw, commission…) or "root"; `userId` that portal's own
 * id for the person where known — the Salesperson and CSE pages ask for a person's recordings by it.
 */
export interface IPocketPerson {
  _id: Types.ObjectId;
  email: string;
  portal: string;
  portalName: string;
  userId: string;
  name: string;
  role: string;
  setBy: string;
  createdAt: Date;
  updatedAt: Date;
}

const pocketPersonSchema = new Schema<IPocketPerson>(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    portal: { type: String, required: true, trim: true },
    portalName: { type: String, default: "" },
    userId: { type: String, default: "" },
    name: { type: String, required: true, trim: true },
    role: { type: String, default: "" },
    setBy: { type: String, default: "" },
  },
  { timestamps: true, versionKey: false },
);

export const PocketPerson = mongoose.model<IPocketPerson>("PocketPerson", pocketPersonSchema);
