"use client";

/**
 * Owns the NFO/artwork write actions: preview, apply and undo of one run.
 *
 * Preview and apply share one busy flag because both write the same report
 * slot; undo belongs to the applied run's id.
 */

import { useState } from "react";
import { apiJson, errorText } from "../../../lib/api";
import type {
  MetadataWriteReportView,
  MetadataWriteUndoResponse,
} from "../../../lib/types";
import { METADATA_WRITE_PATH, metadataWriteUndoPath } from "./metadataModel";

export interface MetadataWritesState {
  writePreview: MetadataWriteReportView | null;
  writeApplied: MetadataWriteReportView | null;
  writeBusy: boolean;
  writeError: string | null;
  undoPreview: MetadataWriteUndoResponse | null;
  undoApplied: MetadataWriteUndoResponse | null;
  writeMetadata: (dryRun: boolean) => Promise<void>;
  undoWrite: (runId: string, dryRun: boolean) => Promise<void>;
}

export function useMetadataWrites(): MetadataWritesState {
  const [writePreview, setWritePreview] = useState<MetadataWriteReportView | null>(null);
  const [writeApplied, setWriteApplied] = useState<MetadataWriteReportView | null>(null);
  const [writeBusy, setWriteBusy] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [undoPreview, setUndoPreview] = useState<MetadataWriteUndoResponse | null>(null);
  const [undoApplied, setUndoApplied] = useState<MetadataWriteUndoResponse | null>(null);

  async function writeMetadata(dryRun: boolean): Promise<void> {
    setWriteBusy(true);
    setWriteError(null);
    try {
      const report = await apiJson<MetadataWriteReportView>(
        METADATA_WRITE_PATH,
        "POST",
        dryRun ? { dryRun: true } : { dryRun: false, confirm: true },
      );
      if (dryRun) {
        setWritePreview(report);
        setWriteApplied(null);
        setUndoPreview(null);
        setUndoApplied(null);
      } else {
        setWriteApplied(report);
        setWritePreview(null);
        setUndoPreview(null);
        setUndoApplied(null);
      }
    } catch (failure) {
      setWriteError(errorText(failure));
    } finally {
      setWriteBusy(false);
    }
  }

  async function undoWrite(runId: string, dryRun: boolean): Promise<void> {
    setWriteBusy(true);
    setWriteError(null);
    try {
      const report = await apiJson<MetadataWriteUndoResponse>(
        metadataWriteUndoPath(runId),
        "POST",
        { dryRun },
      );
      if (dryRun) {
        setUndoPreview(report);
        setUndoApplied(null);
      } else {
        setUndoApplied(report);
        setUndoPreview(null);
      }
    } catch (failure) {
      setWriteError(errorText(failure));
    } finally {
      setWriteBusy(false);
    }
  }

  return {
    writePreview,
    writeApplied,
    writeBusy,
    writeError,
    undoPreview,
    undoApplied,
    writeMetadata,
    undoWrite,
  };
}
