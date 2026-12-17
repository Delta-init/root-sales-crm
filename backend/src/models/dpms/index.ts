/** Every DPMS model, for the migration script and the checks. Each collection is named dpms_*. */
export * from "./orgModels.js";
export * from "./peopleModels.js";
export * from "./configModels.js";
export * from "./syncModels.js";

import { DpmsOrgUnit, DpmsOrgLink } from "./orgModels.js";
import { DpmsEmployee, DpmsDesignation, DpmsCadre, DpmsHistoryRaw, DpmsAssignment } from "./peopleModels.js";
import { DpmsSubject, DpmsSettingsVersion, DpmsGrant } from "./configModels.js";
import { DpmsSyncRun, DpmsSyncItem, DpmsSyncCheckpoint, DpmsAudit } from "./syncModels.js";

export const DPMS_MODELS = [
  DpmsOrgUnit, DpmsOrgLink,
  DpmsEmployee, DpmsDesignation, DpmsCadre, DpmsHistoryRaw, DpmsAssignment,
  DpmsSubject, DpmsSettingsVersion, DpmsGrant,
  DpmsSyncRun, DpmsSyncItem, DpmsSyncCheckpoint, DpmsAudit,
] as const;
