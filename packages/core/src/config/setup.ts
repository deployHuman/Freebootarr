import { num } from "./spec.js";

/**
 * The setup wizard's own bounds. Browsing a share is a filesystem read, not an
 * outbound request, so it does not belong to `http`; and it is the one number
 * an operator with a slow share will want to raise, which is why it is here
 * rather than a constant in the module that waits.
 */
export const setup = Object.freeze({
  folderTimeoutMs: num(
    "setup.folder_timeout_ms",
    10_000,
    1_000,
    120_000,
    "Longest a folder listing may take before it answers that the folder did not reply. " +
      "Raise it on a slow network share; a mount whose server is gone waits for minutes either way.",
    "milliseconds",
  ),
  /**
   * Rows one listing answers. More than a person scrolls and fewer than a
   * folder of seasons; a directory with more matches is narrowed by the
   * search box rather than paged, so this is the ceiling on a rendered list.
   */
  folderMaxEntries: num(
    "setup.folder_max_entries",
    200,
    25,
    5_000,
    "Rows one folder listing returns before it says the list was cut.",
    "count",
  ),
});

/**
 * Release-name reading. One cap, in the one module that reads names: a title
 * is a line, not a document, and anything longer is a caller with the wrong
 * field — the cost of reading it is ours, so the refusal is ours to make.
 *
 * Keyless: the parser is pure and synchronous, called from the RSS walk and
 * from every adapter, and it cannot open the database for an override. A key
 * here would be a switch an operator could set and no code path would read.
 */
export const parser = Object.freeze({
  maxNameLength: num(
    null,
    1_024,
    64,
    64_000,
    "Longest release name the parser reads; a longer one is refused, not truncated.",
    "count",
  ),
});
