import { LIBRARY_ACTION } from "../actions";
import { EVENT_TYPE, FACT_LABEL } from "../constants";
import { EventFacts } from "../facts";
import { asNumber, asRecord, asText, formatScalar } from "../format";
import type { EventExplainer } from "../types";
import { explainFallback } from "./fallback";
import { explainLibraryExtra } from "./library-extra";

export const explainLibrary: EventExplainer = (event, payload, eventClass) => {
  if (event.type === EVENT_TYPE.libraryAdopted) {
    const path = asText(payload.path) ?? "a file";
    const scanId = asText(payload.scanId);
    const itemId = asNumber(payload.itemId);
    const origin = asText(payload.origin);
    const facts = new EventFacts();
    facts
      .add(FACT_LABEL.path, path, true)
      .add(FACT_LABEL.media, event.mediaType)
      .add(FACT_LABEL.scan, scanId, true)
      .add(FACT_LABEL.scanItem, itemId === null ? null : String(itemId), true)
      .add(FACT_LABEL.origin, origin);
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: "Library · file adopted",
      title: `Adopted “${path}”`,
      explanation:
        "The library scan recorded an existing file as owned by Freebootarr. Adopting reads the file and writes the library record; it never changes the media file.",
      facts: facts.toArray(),
      actions: [LIBRARY_ACTION],
      decision: null,
    };
  }

  if (event.type === EVENT_TYPE.libraryScanFinished) {
    const state = asText(payload.state) ?? "finished";
    const items = asNumber(payload.items);
    const warnings = asNumber(payload.warnings);
    const refusals = asRecord(payload.refusals);
    const facts = new EventFacts();
    facts
      .add(FACT_LABEL.state, state)
      .add(FACT_LABEL.filesRecorded, items === null ? null : String(items), true)
      .add(FACT_LABEL.warnings, warnings === null ? null : String(warnings), true)
      .add(
        FACT_LABEL.refusals,
        refusals !== null && Object.keys(refusals).length > 0 ? formatScalar(refusals) : null,
      )
      .add(FACT_LABEL.scan, event.subjectId, true);
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: "Library · scan finished",
      title:
        items === null
          ? `Library scan ${state}`
          : `Library scan ${state}: ${items} file${items === 1 ? "" : "s"} recorded`,
      explanation: `A folder scan finished. Adopted files appear as separate ${EVENT_TYPE.libraryAdopted} rows; scanning never changes the media files.`,
      facts: facts.toArray(),
      actions: [LIBRARY_ACTION],
      decision: null,
    };
  }

  if (event.type === EVENT_TYPE.libraryAutoImportFinished) {
    const imported = asNumber(payload.imported) ?? 0;
    const alreadyOwned = asNumber(payload.alreadyOwned) ?? 0;
    const refused = asNumber(payload.refused) ?? 0;
    const catalogKeys = asNumber(payload.catalogKeys);
    const facts = new EventFacts();
    facts
      .addNumber(FACT_LABEL.imported, imported)
      .addNumber(FACT_LABEL.alreadyOwned, alreadyOwned)
      .addNumber(FACT_LABEL.refused, refused)
      .add(
        FACT_LABEL.catalogKeys,
        catalogKeys === null ? null : String(catalogKeys),
        true,
      )
      .add(FACT_LABEL.scan, event.subjectId, true);
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: "Library · automatic import finished",
      title: `Automatic import finished: ${imported} added`,
      explanation:
        "The optional automatic import after a scan finished. It records how many files became library records and how many were already owned or refused.",
      facts: facts.toArray(),
      actions: [LIBRARY_ACTION],
      decision: null,
    };
  }

  if (event.type === EVENT_TYPE.libraryMetadataRefreshed) {
    const scanned = asNumber(payload.scanned) ?? 0;
    const saved = asNumber(payload.written) ?? 0;
    const writesEnabled = typeof payload.writesEnabled === "boolean" ? payload.writesEnabled : null;
    const filesWritten = asNumber(payload.writeWritten) ?? 0;
    const facts = new EventFacts()
      .addNumber(FACT_LABEL.metadataScanned, scanned)
      .addNumber(FACT_LABEL.metadataSaved, saved)
      .addNumber(FACT_LABEL.metadataLocal, asNumber(payload.local))
      .addNumber(FACT_LABEL.metadataOnline, asNumber(payload.online))
      .addNumber(FACT_LABEL.metadataReview, asNumber(payload.review))
      .addNumber(FACT_LABEL.metadataMissing, asNumber(payload.missing))
      .addNumber(FACT_LABEL.metadataSkipped, asNumber(payload.skipped))
      .addNumber(FACT_LABEL.metadataErrors, asNumber(payload.errors))
      .addBoolean(FACT_LABEL.writesEnabled, writesEnabled);
    if (writesEnabled === true) {
      facts
        .addNumber(FACT_LABEL.writePages, asNumber(payload.writePages))
        .addNumber(FACT_LABEL.writeScanned, asNumber(payload.writeScanned))
        .addNumber(FACT_LABEL.writeFilesWritten, asNumber(payload.writeWritten))
        .addNumber(FACT_LABEL.writeFilesSkipped, asNumber(payload.writeSkipped))
        .addNumber(FACT_LABEL.writeFilesRefused, asNumber(payload.writeRefused))
        .addNumber(FACT_LABEL.writeFilesFailed, asNumber(payload.writeFailed));
    }
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: "Library · metadata refreshed",
      title:
        writesEnabled === true
          ? `Metadata refreshed: ${saved} saved, ${filesWritten} file${filesWritten === 1 ? "" : "s"} written`
          : `Metadata refreshed: ${saved} catalog record${saved === 1 ? "" : "s"} saved`,
      explanation:
        "The library checked every catalog title in the run, saved updated metadata and review matches, and — when library.write_metadata is on — followed with the NFO/artwork writer on the same run. The facts show what the pass found, what was saved and what the writer changed.",
      facts: facts.toArray(),
      actions: [LIBRARY_ACTION],
      decision: null,
    };
  }

  const extra = explainLibraryExtra(event, payload, eventClass);
  if (extra !== null) return extra;

  return explainFallback(event, payload, eventClass);
};
