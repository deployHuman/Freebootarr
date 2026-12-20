import { PLAN } from "../constants.js";
import type { MountPlanAuth, MountPlanFile } from "../types.js";
import { planFile } from "./file.js";

export function credentialsExample(auth: Extract<MountPlanAuth, { kind: "account" }>): MountPlanFile {
  return planFile(PLAN.credentialsFile, "conf", "text/plain", [
    `username=${auth.username}`,
    "password=REPLACE_ME",
    ...(auth.domain === undefined || auth.domain === "" ? [] : [`domain=${auth.domain}`]),
  ]);
}
