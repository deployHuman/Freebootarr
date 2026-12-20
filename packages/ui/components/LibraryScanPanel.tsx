"use client";

/**
 * "Import my existing files": the scan preview and the adoption decision.
 *
 * The panel never adopts silently. Confirmed items start unticked, possible
 * items are shown with the explicit "tick to adopt" rule, and the first
 * adoption request is a dry run whose result is rendered before the apply
 * button exists. The library is reloaded only after an apply.
 */

import { Button, Card, Empty, ErrorNote, Loading } from "./ui";
import { useLibraryScan } from "./scan/useLibraryScan";
import { ScanHistory } from "./scan/ScanHistory";
import { ScanOptions } from "./scan/ScanOptions";
import { ScanRunHeader } from "./scan/ScanRunHeader";
import { ScanSections } from "./scan/ScanSections";
import { ScanResultsStack } from "./scan/ScanResultsStack";
import { ScanSelectionBar } from "./scan/ScanSelectionBar";

export interface LibraryScanPanelProps {
  /** Called after an adoption is applied, so the list and counts refresh. */
  onAdopted: () => void;
  attention?: boolean;
  onReview?: () => void;
}

export function LibraryScanPanel({ onAdopted, attention = false, onReview }: LibraryScanPanelProps) {
  const scan = useLibraryScan({ onAdopted, attention });

  return (
    <>
      <Card
        title={attention ? "Unidentified files" : "Add existing files"}
        subtitle={attention ? "Files the selected scan could not identify." : "Matched files are added automatically. Nothing is moved or rewritten."}
        actions={attention ? undefined :
          <div className="toolbar">
            {scan.run !== null && scan.running ? (
              <Button small onClick={() => void scan.cancel()} disabled={scan.busy}>
                Cancel scan
              </Button>
            ) : (
              <Button small variant="primary" onClick={() => void scan.start()} disabled={scan.busy}>
                {scan.busy ? "Scanning…" : "Scan and import"}
              </Button>
            )}
          </div>
        }
      >
        {!attention && (
          <ScanOptions
            fingerprint={scan.fingerprint}
            onFingerprintChange={scan.setFingerprint}
            settings={scan.settings}
            onLidarrSaved={scan.onLidarrSaved}
          />
        )}

        {scan.error !== null && <ErrorNote>{scan.error}</ErrorNote>}

        <ScanHistory
          runs={scan.history}
          page={scan.historyPage}
          openId={scan.run?.id ?? null}
          busy={scan.busy}
          onOpen={scan.openRun}
          onMore={scan.showOlder}
        />

        {scan.run === null ? (
          scan.busy ? (
            <Loading label="walking the roots" />
          ) : (
            <Empty title="No scan has been read yet">
              Start one to see what the library roots already hold.
            </Empty>
          )
        ) : (
          <>
            <ScanRunHeader
              run={scan.run}
              attention={attention}
              busy={scan.busy}
              running={scan.running}
              done={scan.done}
              unmatchedTotal={scan.unmatchedTotal}
              importResult={scan.importResult}
              onReview={onReview}
              onImportAllMatched={() => void scan.importAllMatched()}
            />

            <ScanSections
              attention={attention}
              busy={scan.busy}
              tab={scan.tab}
              unmatchedTotal={scan.unmatchedTotal}
              confirmedTotal={scan.confirmedTotal}
              possibleTotal={scan.possibleTotal}
              sections={scan.sections}
              selected={scan.selected}
              onChooseSection={scan.chooseSection}
              onLoadMore={scan.loadMore}
              onToggleItem={scan.toggle}
              onToggleGroup={scan.toggleGroup}
              onSelectAllConfirmed={scan.selectAllConfirmed}
            />

            {!attention && scan.done && (
              <div className="small muted" style={{ margin: "10px 0" }}>
                Scans started here add matched files automatically. Re-import, organisation and tag repair are separate actions.
              </div>
            )}

            {!attention && scan.done && (scan.hasSelection || scan.hasResults) && (
              <ScanResultsStack
                resultsRef={scan.resultsRef}
                busy={scan.busy}
                hasSelection={scan.hasSelection}
                hasResults={scan.hasResults}
                applied={scan.applied}
                result={scan.result}
                organisePlan={scan.organisePlan}
                undoPlan={scan.undoPlan}
                tagRepair={scan.tagRepair}
                template={scan.template}
                allowBulk={scan.allowBulk}
                organiseSelected={scan.organiseSelected}
                musicSelected={scan.musicSelected}
                templates={scan.templates}
                musicFolderTemplate={scan.musicFolderTemplate}
                musicFileTemplate={scan.musicFileTemplate}
                onClear={scan.clearSelection}
                onTemplateChange={scan.setTemplate}
                onAllowBulkChange={scan.setAllowBulk}
                onOrganise={scan.organise}
                onUndo={scan.undo}
                onRepair={scan.repair}
              />
            )}
          </>
        )}
      </Card>

      {!attention && scan.done && (scan.hasSelection || scan.hasResults) && (
        <ScanSelectionBar
          selectedCount={scan.selected.size}
          busy={scan.busy}
          hasSelection={scan.hasSelection}
          hasResults={scan.hasResults}
          result={scan.result}
          onAdopt={scan.adopt}
          onReveal={scan.revealResults}
          onClear={scan.clearSelection}
        />
      )}
    </>
  );
}
