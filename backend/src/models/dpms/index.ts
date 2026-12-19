/** Every DPMS model, for the migration script and the checks. Each collection is named dpms_*. */
export * from "./orgModels.js";
export * from "./peopleModels.js";
export * from "./configModels.js";
export * from "./syncModels.js";
export * from "./accessModels.js";
export * from "./dataModels.js";
export * from "./kpiModels.js";
export * from "./approvalModels.js";
export * from "./scorecardModels.js";
export * from "./orgSnapshotModels.js";
export * from "./calcModels.js";

import { DpmsOrgUnit, DpmsOrgLink } from "./orgModels.js";
import { DpmsEmployee, DpmsDesignation, DpmsCadre, DpmsHistoryRaw, DpmsAssignment } from "./peopleModels.js";
import { DpmsSubject, DpmsSettingsVersion } from "./configModels.js";
import { DpmsRole, DpmsGrant, DpmsIdentityLink, DpmsSystemState } from "./accessModels.js";
import { DpmsSyncRun, DpmsSyncItem, DpmsSyncCheckpoint, DpmsAudit } from "./syncModels.js";
import { DATA_MODELS } from "./dataModels.js";
import { KPI_MODELS } from "./kpiModels.js";
import { APPROVAL_MODELS } from "./approvalModels.js";
import { SCORECARD_MODELS } from "./scorecardModels.js";
import { ORG_SNAPSHOT_MODELS } from "./orgSnapshotModels.js";
import { CALC_MODELS } from "./calcModels.js";

export const DPMS_MODELS = [
  DpmsOrgUnit, DpmsOrgLink,
  DpmsEmployee, DpmsDesignation, DpmsCadre, DpmsHistoryRaw, DpmsAssignment,
  DpmsSubject, DpmsSettingsVersion, DpmsRole, DpmsGrant, DpmsIdentityLink, DpmsSystemState,
  DpmsSyncRun, DpmsSyncItem, DpmsSyncCheckpoint, DpmsAudit,
  ...DATA_MODELS,
  ...KPI_MODELS,
  ...APPROVAL_MODELS,
  ...SCORECARD_MODELS,
  ...ORG_SNAPSHOT_MODELS,
  ...CALC_MODELS,
] as const;
