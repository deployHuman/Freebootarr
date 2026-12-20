"use client";

import { Button, ViewSwitcher } from "../ui";
import { ScanSection, UnmatchedSection } from "./ScanSection";
import type { SectionData, SectionKey } from "./scan-model";

const SECTION_LABEL: Record<SectionKey, string> = {
  unmatched: "Unmatched",
  confirmed: "Confirmed",
  possible: "Possible",
};

/** The section tabs and the rows of whichever section is open. */
export function ScanSections({
  attention,
  busy,
  tab,
  unmatchedTotal,
  confirmedTotal,
  possibleTotal,
  sections,
  selected,
  onChooseSection,
  onLoadMore,
  onToggleItem,
  onToggleGroup,
  onSelectAllConfirmed,
}: {
  attention: boolean;
  busy: boolean;
  tab: SectionKey;
  unmatchedTotal: number;
  confirmedTotal: number;
  possibleTotal: number;
  sections: Record<SectionKey, SectionData>;
  selected: ReadonlySet<number>;
  onChooseSection: (key: SectionKey) => void;
  onLoadMore: (key: SectionKey) => void;
  onToggleItem: (id: number) => void;
  onToggleGroup: (ids: readonly number[]) => void;
  onSelectAllConfirmed: () => void;
}) {
  return (
    <>
      <div className="divider" />
      {!attention && <ViewSwitcher label="Scan sections">
        {(["unmatched", "confirmed", "possible"] as const).map((key) => {
          const total = key === "unmatched" ? unmatchedTotal : key === "confirmed" ? confirmedTotal : possibleTotal;
          return (
            <button
              key={key}
              type="button"
              className={`tab${tab === key ? " active" : ""}`}
              aria-pressed={tab === key}
              onClick={() => onChooseSection(key)}
            >
              {SECTION_LABEL[key]} ({total})
            </button>
          );
        })}
      </ViewSwitcher>}

      <div className="scan-tab-body">
        {(attention || tab === "unmatched") && (
          <UnmatchedSection
            section={sections.unmatched}
            total={unmatchedTotal}
            onLoadMore={() => onLoadMore("unmatched")}
          />
        )}
        {!attention && tab === "confirmed" && (
          <>
            {sections.confirmed.items.length > 0 && (
              <div className="toolbar" style={{ margin: "10px 0 8px" }}>
                <Button small disabled={busy} onClick={onSelectAllConfirmed}>
                  Select all confirmed shown
                </Button>
              </div>
            )}
            <ScanSection
              section={sections.confirmed}
              total={confirmedTotal}
              selected={selected}
              onToggleItem={onToggleItem}
              onToggleGroup={onToggleGroup}
              onLoadMore={() => onLoadMore("confirmed")}
            />
          </>
        )}
        {!attention && tab === "possible" && (
          <>
            <div className="small muted" style={{ marginTop: 10, marginBottom: 8 }}>
              One signal only. These are imported automatically as folder-derived titles;
              organise refuses them.
            </div>
            <ScanSection
              section={sections.possible}
              total={possibleTotal}
              selected={selected}
              onToggleItem={onToggleItem}
              onToggleGroup={onToggleGroup}
              onLoadMore={() => onLoadMore("possible")}
            />
          </>
        )}
      </div>
    </>
  );
}
