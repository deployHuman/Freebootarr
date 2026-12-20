import type { CommandDefinition } from "../../command.js";
import { UsageError } from "../../errors.js";
import type { SetupScanRecorded, SetupScanResponse } from "../../api-types.js";
import { BASE } from "./shared.js";

/**
 * The one line a `--save` scan adds. The count is the store's, not the scan's:
 * a host that was named but refused is not a row, and claiming it would make
 * the summary the second, wrong source of truth.
 */
function recordedLine(recorded: SetupScanRecorded): string {
  const saved = recorded.saved;
  return saved === 1 ? "recorded 1 file server" : `recorded ${saved} file servers`;
}

/**
 * The network scan, from a terminal.
 *
 * `--consent` is required rather than defaulted: the same rule the route enforces,
 * because a script that scans a network by accident is exactly the accident the
 * flag exists to prevent. A refused host is reported per host — "not installed"
 * and "firewalled" are different answers and a person can only fix the second.
 */
export const setupScanCommand: CommandDefinition = {
  name: "setup scan",
  summary:
    "Probe a private address or /24 for media servers and download clients. Requires --consent; never scans a public range. Read-only unless --save records the file servers it confirmed. A whole /24 takes minutes, so pass --timeout 120000.",
  // `--save` writes a device row, so the safety surface must not advertise a
  // read-only command: `commands --json` is what an unattended caller reads
  // before deciding it is safe to run. Without `--save` the route writes
  // nothing, and the global `--dry-run` still sends no request at all.
  mutates: true,
  endpoint: "POST /api/setup/scan",
  args: [
    {
      name: "--target",
      required: true,
      type: "string",
      description:
        "an address or a /24 prefix inside the private ranges, or several separated by commas",
    },
    {
      name: "--consent",
      required: true,
      type: "boolean",
      description: "must be given: the scan probes every host in the range",
    },
    {
      name: "--timeout-ms",
      required: false,
      type: "number",
      description: "per-probe timeout, if the default is too short for the network",
    },
    {
      name: "--backend",
      required: false,
      type: "string",
      description: 'port-state backend: "connect" (default) or "naabu"',
    },
    {
      name: "--scan-type",
      required: false,
      type: "string",
      description: 'naabu scan type: "connect" or "syn" (SYN needs CAP_NET_RAW)',
    },
    {
      name: "--thorough",
      required: false,
      type: "boolean",
      description: "also port-scan hosts that did not answer the liveness check",
    },
    {
      name: "--storage",
      required: false,
      type: "boolean",
      description:
        "also ask each host's file-sharing services to list their shares; it sends no credential",
    },
    {
      name: "--save",
      required: false,
      type: "boolean",
      description:
        "record the file servers the storage pass confirmed; a device row, nothing is mounted",
    },
  ],
  example:
    "freebootarr setup scan --target 192.168.1.0/24 --consent --storage --save --timeout 120000 --json",
  async run({ client }, args) {
    const timeoutMs = args.number("--timeout-ms");
    const backend = args.string("--backend");
    const scanType = args.string("--scan-type");
    const thorough = args.boolean("--thorough") === true;
    const storage = args.boolean("--storage") === true;
    const save = args.boolean("--save") === true;
    if (save && !storage) {
      // The server refuses this combination too; naming it here keeps a
      // pointless round trip and its 400 out of a script's log.
      throw new UsageError("--save needs --storage: only the storage pass names a device to record");
    }
    const targets = (args.string("--target") ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    const payload = await client.request<SetupScanResponse>("POST", `${BASE}/scan`, {
      body: {
        ...(targets.length > 1 ? { targets } : { target: targets[0] ?? "" }),
        consent: args.boolean("--consent") === true,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(backend === undefined ? {} : { backend }),
        ...(scanType === undefined ? {} : { scanType }),
        ...(thorough ? { thorough: true } : {}),
        ...(storage ? { includeStorage: true } : {}),
        // Omitted means "record nothing", which is the server's own default; a
        // read-only command's body stays exactly what it was.
        ...(save ? { persist: true } : {}),
      },
    });

    const unnamed = payload.answers.map((answer) => `${answer.host}:${answer.port}`);
    // One line per device, not a column: the table is app rows, and a device has
    // no app id or port to put in them.
    const devices = (payload.storage ?? []).map(
      (candidate) =>
        `${candidate.label} at ${candidate.host} ` +
        `(${[candidate.confidence, ...candidate.protocols].join(", ")})`,
    );
    const recorded = payload.recorded;
    const refusal = recorded?.refusals?.[0];
    const notes = [
      unnamed.length === 0 ? null : `answered, not identified: ${unnamed.join(", ")}`,
      ...devices,
      recorded === undefined ? null : recordedLine(recorded),
      // A count below the number of confirmed devices needs its reason, or the
      // gap reads as "the scan changed its mind".
      refusal === undefined ? null : `not recorded: ${refusal}`,
      payload.silentHosts !== undefined &&
      payload.silentHosts.length > 0 &&
      payload.thorough !== true
        ? `${payload.silentHosts.length} hosts did not answer on any port; rerun with --thorough to ask them again with the longer window.`
        : null,
      payload.notReported !== undefined && payload.notReported > 0
        ? `${payload.notReported} requested host/port checks were not reported by the backend.`
        : null,
      payload.unknownPorts !== undefined && payload.unknownPorts > 0
        ? `${payload.unknownPorts} ports stayed unknown within the fast window; a thorough scan retries them.`
        : null,
      payload.hint,
    ].filter((entry): entry is string => entry !== null && entry.length > 0);

    return {
      data: payload,
      table: {
        columns: ["host", "port", "app", "confidence", "evidence"],
        rows: payload.candidates.map((candidate) => [
          candidate.host,
          String(candidate.port),
          candidate.label,
          candidate.confidence,
          candidate.evidence.map((entry) => entry.seen).join("; "),
        ]),
      },
      // Only the confirmed apps: a `possible` is one signal, and a script that
      // pre-fills a connection from one is the guess this design refuses.
      //
      // A storage device is deliberately absent even when confirmed: it is not an
      // app id and has no app port, so printing one would invite `providers add`
      // to be called with a NAS address. Devices are named in the text instead.
      quiet: payload.candidates
        .filter((candidate) => candidate.confidence === "confirmed")
        .map((candidate) => `${candidate.host}:${candidate.port}`),
      ...(notes.length === 0 ? {} : { text: notes.join("\n") }),
    };
  },
};
