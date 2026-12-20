/**
 * The Overview route.
 *
 * One read-only GET: the core aggregate answers the record and the file
 * system, and this handler hands it the live wanted list and the process's
 * scheduler runs so the window covers them too. No router action, no write.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  DASHBOARD_WINDOWS,
  dashboardSummary,
  isDashboardWindow,
  type DashboardSummary,
  type DashboardWindowKey,
} from "@freebootarr/core";
import type { JobRun } from "@freebootarr/core";
import { HttpError, queryValue, requireMethod, send } from "./http.js";
import type { JobsDeps } from "./jobs.js";
import type { WantedDeps } from "./wanted.js";

export interface DashboardDeps {
  readonly jobs: Pick<JobsDeps, "scheduler" | "store">;
  readonly wanted: Pick<WantedDeps, "store">;
}

const JOB_RUN_WINDOW = 1000;

/** The aggregate, with live wanted items and scheduler runs folded in. */
export function dashboardFor(
  deps: DashboardDeps,
  window?: DashboardWindowKey,
  now: Date = new Date(),
): DashboardSummary {
  const runs: JobRun[] = deps.jobs.store.list({ limit: JOB_RUN_WINDOW });
  return dashboardSummary({
    ...(window === undefined ? {} : { window }),
    now,
    wantedItems: deps.wanted.store.list(),
    jobs: {
      running: deps.jobs.scheduler.isRunning(),
      jobs: deps.jobs.scheduler.list(),
      runs,
    },
  });
}

export async function handleDashboard(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  _method: string,
  deps: DashboardDeps,
): Promise<boolean> {
  if (path !== "/api/dashboard") return false;
  if (!requireMethod(request, response, ["GET"])) return true;

  const raw = queryValue(url, "window");
  if (raw !== undefined && !isDashboardWindow(raw)) {
    throw new HttpError(400, `window must be one of ${DASHBOARD_WINDOWS.join(", ")}`);
  }
  send(response, 200, dashboardFor(deps, raw));
  return true;
}
