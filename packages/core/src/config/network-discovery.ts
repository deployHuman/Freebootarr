import { num, en, textOf, hiddenFromSettings } from "./spec.js";

/**
 * Network discovery: bounded on purpose.
 *
 * A scan touches a stranger's devices as well as the user's, so every number
 * here is a cap rather than a preference. They are settings because a large
 * house and a single machine want different host counts; they are **not**
 * request parameters, because a scan that a body can widen is a scan that will
 * be widened by mistake.
 */
export const discovery = Object.freeze({
  maxHosts: num(
    "discovery.max_hosts",
    254,
    1,
    1_024,
    "Most hosts one network may touch. A /24 is 254; a wider sweep needs a deliberate change here.",
    "count",
  ),
  maxTargets: num(
    "discovery.max_targets",
    3,
    1,
    8,
    "Most networks one discovery scan may include. Each is still capped by discovery.max_hosts.",
    "count",
  ),
  concurrency: num(
    "discovery.concurrency",
    24,
    1,
    32,
    "Hosts identified at once. The port check uses discovery.probes and discovery.per_host instead. A storage pass that finds nothing spends its whole window per probe, so this is the knob that decides how long identification takes.",
    "count",
  ),
  timeoutMs: num(
    "discovery.timeout_ms",
    1_500,
    200,
    10_000,
    "How long one identification probe may take before the host is treated as not answering.",
    "milliseconds",
  ),
  portMs: num(
    "discovery.port_ms",
    300,
    100,
    2_000,
    "How long one port-open check may take. A port that does not accept in this window is not identified in the fast pass.",
    "milliseconds",
  ),
  probes: num(
    "discovery.probes",
    96,
    1,
    256,
    "Port checks in flight across the whole sweep. The per-host cap keeps one device from taking the budget; 96 asks a /24 in about 12 s on a LAN, where 128 was measured to drop handshakes on wifi.",
    "count",
  ),
  perHost: num(
    "discovery.per_host",
    4,
    1,
    16,
    "Port checks in flight to one host. Small on purpose: sixteen simultaneous connects look like a flood.",
    "count",
  ),
  backend: en<"connect" | "naabu">(
    "discovery.backend",
    "connect",
    ["connect", "naabu"],
    "Which port-state backend the sweep uses. The built-in connect path is the default; naabu is the bundled external scanner in the compose image.",
  ),
  scanType: en<"connect" | "syn">(
    "discovery.scan_type",
    "connect",
    ["connect", "syn"],
    "naabu's scan type. SYN needs CAP_NET_RAW on the naabu binary and the container; connect works as the service user.",
  ),
  naabuPath: hiddenFromSettings(
    textOf(
      "discovery.naabu_path",
      "/usr/local/bin/naabu",
      "Path to the pinned naabu binary, used only when discovery.backend is naabu.",
    ),
  ),
  naabuRate: num(
    "discovery.naabu_rate",
    500,
    1,
    100_000,
    "naabu's packet rate. A home LAN does not need a flood; the report records the bound.",
    "count",
  ),
  naabuRetries: num(
    "discovery.naabu_retries",
    1,
    0,
    10,
    "naabu's retries. One retry recovered a port that a retry-free SYN run missed.",
    "count",
  ),
  progressMs: num(
    null,
    500,
    100,
    10_000,
    "How often a streamed scan may write a progress line. The final host always writes.",
    "milliseconds",
  ),
});
