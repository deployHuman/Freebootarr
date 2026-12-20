/**
 * Error construction shared by the Torznab adapter's modules.
 *
 * `invalid-response` is the adapter's verdict on a payload it cannot trust;
 * keeping the one constructor here means every module reports that verdict
 * under the same error kind instead of each spelling the literal again.
 */

import { IndexerError } from "../types.js";

export function invalidResponse(message: string): IndexerError {
  return new IndexerError("invalid-response", message);
}
