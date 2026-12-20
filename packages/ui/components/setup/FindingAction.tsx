import { Badge, Button } from "../ui";
import { serviceName } from "../../lib/services";
import type {
  ArrImportKind,
  MediaServerImplementation,
  ProviderImplementation,
} from "../../lib/types";
import { ConfidenceStatus, type ScanCandidate } from "../scan";
import { isArrImportKind } from "./catalogue";
import type { PendingPanel } from "./addPanels";

/**
 * What this build can do with one finding. Resolved once per row so the status
 * and the action cannot disagree: `unsupported` means there is no panel to open,
 * and the row says so with a pill instead of a sentence repeated in every cell.
 */
export type FindingSupport =
  | { readonly state: "addable"; readonly panel: PendingPanel }
  | { readonly state: "import"; readonly kind: ArrImportKind; readonly baseUrl: string }
  | { readonly state: "unsupported" }
  /** The catalogue of adapters is still being read. */
  | { readonly state: "checking" }
  /** The catalogue itself could not be read; a reason is all we can offer. */
  | { readonly state: "unreadable"; readonly note: string };

export function findingSupport(
  candidate: ScanCandidate,
  adapters: readonly ProviderImplementation[] | null,
  adapterError: string | null,
  mediaServers: readonly MediaServerImplementation[] | null,
  mediaServerError: string | null,
): FindingSupport {
  if (candidate.kind === "manager") {
    return isArrImportKind(candidate.app)
      ? {
          state: "import",
          kind: candidate.app,
          baseUrl: `http://${candidate.host}:${candidate.port}`,
        }
      : { state: "unsupported" };
  }

  if (candidate.kind === "media-server") {
    if (mediaServerError !== null) {
      return {
        state: "unreadable",
        note: `This build's media-server adapters could not be read: ${mediaServerError}`,
      };
    }
    if (mediaServers === null) return { state: "checking" };
    const implementation = mediaServers.find((entry) => entry.id === candidate.app) ?? null;
    if (implementation === null || !implementation.available) return { state: "unsupported" };
    return {
      state: "addable",
      panel: { kind: "integration", target: candidate, implementation },
    };
  }

  if (adapterError !== null) {
    return {
      state: "unreadable",
      note: `This build's client adapters could not be read: ${adapterError}`,
    };
  }
  if (adapters === null) return { state: "checking" };
  const implementation = adapters.find((entry) => entry.id === candidate.app) ?? null;
  if (implementation === null || !implementation.available) return { state: "unsupported" };
  return { state: "addable", panel: { kind: "client", target: candidate, implementation } };
}

/** The status pill is how sure the sweep is; support is the action cell's business. */
export function FindingStatus({ candidate }: { candidate: ScanCandidate }) {
  return <ConfidenceStatus candidate={candidate} />;
}

/**
 * The one action a row can offer. A recognised service this build cannot store
 * says **Unsupported** here — in the action it cannot take — while the status
 * cell keeps saying how sure the sweep is that it is that service at all.
 */
export function FindingAction({
  candidate,
  support,
  onAdd,
  onImport,
}: {
  candidate: ScanCandidate;
  support: FindingSupport;
  onAdd: (panel: PendingPanel) => void;
  onImport: (kind: ArrImportKind, baseUrl: string, label: string) => void;
}) {
  if (support.state === "import") {
    return (
      <Button
        small
        onClick={() => onImport(support.kind, support.baseUrl, serviceName(candidate.app, candidate.label))}
      >
        Import settings
      </Button>
    );
  }
  if (support.state === "addable") {
    return (
      <Button small onClick={() => onAdd(support.panel)}>
        Add {serviceName(candidate.app, candidate.label)}
      </Button>
    );
  }
  if (support.state === "checking") return <span className="small faint">Checking…</span>;
  if (support.state === "unreadable") return <span className="small faint">{support.note}</span>;
  return <Badge tone="neutral">Unsupported</Badge>;
}
