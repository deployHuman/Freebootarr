"use client";

import type { RefObject } from "react";
import { Button, Field } from "../ui";
import type {
  LibraryAdoptResponse,
  OrganisePlanResponse,
  SettingsDescription,
  TagRepairResponse,
  UndoPlanResponse,
} from "../../lib/types";
import {
  AdoptionResult,
  OrganiseResult,
  TagRepairResultView,
  TemplateGuide,
} from "./ScanResults";

/**
 * The selection summary and the three result surfaces: adoption, organise and
 * tag repair.
 */
export function ScanResultsStack({
  resultsRef,
  busy,
  hasSelection,
  hasResults,
  applied,
  result,
  organisePlan,
  undoPlan,
  tagRepair,
  template,
  allowBulk,
  organiseSelected,
  musicSelected,
  templates,
  musicFolderTemplate,
  musicFileTemplate,
  onClear,
  onTemplateChange,
  onAllowBulkChange,
  onOrganise,
  onUndo,
  onRepair,
}: {
  resultsRef: RefObject<HTMLDivElement | null>;
  busy: boolean;
  hasSelection: boolean;
  hasResults: boolean;
  applied: boolean;
  result: LibraryAdoptResponse | null;
  organisePlan: OrganisePlanResponse | null;
  undoPlan: UndoPlanResponse | null;
  tagRepair: TagRepairResponse | null;
  template: string;
  allowBulk: boolean;
  organiseSelected: number;
  musicSelected: number;
  templates: readonly SettingsDescription[];
  musicFolderTemplate: unknown;
  musicFileTemplate: unknown;
  onClear: () => void;
  onTemplateChange: (value: string) => void;
  onAllowBulkChange: (checked: boolean) => void;
  onOrganise: (dryRun: boolean) => Promise<void>;
  onUndo: (dryRun: boolean) => Promise<void>;
  onRepair: (dryRun: boolean) => Promise<void>;
}) {
  const folderTemplate = typeof musicFolderTemplate === "string" ? musicFolderTemplate : "";
  const fileTemplate = typeof musicFileTemplate === "string" ? musicFileTemplate : "";
  return (
    <div ref={resultsRef} id="scan-selection">
      <div className="divider" />
      <div className="toolbar" style={{ marginBottom: 8 }}>
        <span className="field-label">Selected files</span>
        <span className="small faint">
          {organiseSelected} confirmed · {musicSelected} music
        </span>
        <Button small variant="ghost" disabled={busy || !hasSelection} onClick={() => onClear()}>
          Clear
        </Button>
      </div>
      {result !== null && <AdoptionResult result={result} />}
      {applied && (
        <div className="small" style={{ marginTop: 8 }}>
          Adopted rows are in the files list. Nothing moved.
        </div>
      )}
      <details open={hasResults ? true : undefined} style={{ marginTop: 10 }}>
        <summary className="small">Organise the selected confirmed files</summary>
        <div className="small muted" style={{ margin: "6px 0 8px" }}>
          A conflicting target is renamed into .held; the plan is a dry run until you
          apply it, and every run can be undone.
        </div>
        <div className="toolbar" style={{ marginBottom: 8 }}>
          <Field label="Template override (this run)">
            <input
              className="input"
              type="text"
              value={template}
              placeholder={
                fileTemplate
                  ? `leave blank for ${folderTemplate ? `${folderTemplate}/` : ""}${fileTemplate}`
                  : "leave blank for the configured template"
              }
              onChange={(event) => onTemplateChange(event.target.value)}
            />
          </Field>
          <label className="small">
            <input
              type="checkbox"
              checked={allowBulk}
              onChange={(event) => onAllowBulkChange(event.target.checked)}
            />{" "}
            allow a bulk plan
          </label>
          <Button
            small
            disabled={busy || organiseSelected === 0}
            onClick={() => void onOrganise(true)}
          >
            Preview organise
          </Button>
          {organisePlan?.dryRun === true && organisePlan.counts.moves > 0 && (
            <Button small disabled={busy} onClick={() => void onOrganise(false)}>
              Organise {organisePlan.counts.moves} files
            </Button>
          )}
          {organisePlan?.runId !== null && organisePlan?.runId !== undefined && (
            <>
              <Button small disabled={busy} onClick={() => void onUndo(true)}>
                Preview undo
              </Button>
              {undoPlan?.dryRun === true && undoPlan.steps.length > 0 && (
                <Button small disabled={busy} onClick={() => void onUndo(false)}>
                  Undo {undoPlan.steps.length} moves
                </Button>
              )}
            </>
          )}
        </div>
        <TemplateGuide settings={templates} />
        <OrganiseResult plan={organisePlan} undo={undoPlan} />
      </details>
      <details open={tagRepair !== null ? true : undefined} style={{ marginTop: 10 }}>
        <summary className="small">Repair tags on the selected confirmed music</summary>
        <div className="small muted" style={{ margin: "6px 0 8px" }}>
          Only the fields the scan's template disagrees with are rewritten. Every write
          needs music.write_tags and confirm, and leaves a byte-identical copy under
          .held/tag-repair first. Other formats are refused.
        </div>
        <div className="toolbar" style={{ marginBottom: 8 }}>
          <Button small disabled={busy || musicSelected === 0} onClick={() => void onRepair(true)}>
            Preview tag repair
          </Button>
          {tagRepair?.dryRun === true && tagRepair.counts.planned > 0 && (
            <Button small disabled={busy} onClick={() => void onRepair(false)}>
              Rewrite {tagRepair.counts.planned} files
            </Button>
          )}
          <span className="small faint">{musicSelected} music selected</span>
        </div>
        <TagRepairResultView result={tagRepair} />
      </details>
    </div>
  );
}
