/**
 * Discovery: a bounded, consented probe of the user's own network.
 *
 * The catalogue is the pluggable half — adding a client is one entry whose
 * `identify` reads a recorded payload. The sweep is the policy half: private
 * addresses only, a capped host count, and a candidate only where a probe
 * identified a product (one confirming fingerprint, or two independent hints).
 * Each probe is built on an observed fact.
 */
export * from "./types.js";
export * from "./backends/index.js";
export * from "./catalogue.js";
export * from "./target.js";
export * from "./transports.js";
export * from "./gateway.js";
export * from "./network.js";
export * from "./scan.js";
