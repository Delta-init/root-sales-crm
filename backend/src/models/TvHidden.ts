import mongoose, { Schema, type Types } from "mongoose";

/**
 * People kept off an office TV (the user, 2026-12-09: "an option to hide members on the Sales and Manager TV").
 * One row per person per screen, by CRM user id — a rename doesn't bring them back. Root admins tick them on the
 * Sales TV / Manager TV page; both the signed-in page and the open link leave them out of the list. Their figures
 * still count in the CRM's totals (as dilshad on the Manager TV).
 */
export const TV_HIDE_SCREENS = ["sales-tv", "manager-tv"] as const;
export type TvHideScreen = (typeof TV_HIDE_SCREENS)[number];

export interface ITvHidden {
  _id: Types.ObjectId;
  screen: TvHideScreen;
  crm: "delta" | "draw" | "remote";
  personId: string;
  /** The name when hidden, to list somebody no longer in the CRM's table. */
  name: string;
  hiddenBy: string;
  createdAt: Date;
  updatedAt: Date;
}

const tvHiddenSchema = new Schema<ITvHidden>(
  {
    screen: { type: String, enum: TV_HIDE_SCREENS, required: true },
    crm: { type: String, enum: ["delta", "draw", "remote"], required: true },
    personId: { type: String, required: true, trim: true, maxlength: 64 },
    name: { type: String, default: "", trim: true, maxlength: 200 },
    hiddenBy: { type: String, default: "" },
  },
  { timestamps: true },
);
tvHiddenSchema.index({ screen: 1, crm: 1, personId: 1 }, { unique: true });

export const TvHidden = mongoose.model<ITvHidden>("TvHidden", tvHiddenSchema);
