/**
 * The process's default provider registry, created on first use.
 *
 * Importing the router modules must not open the database, so a test that only
 * exercises a shape stays offline. One singleton is shared by every default
 * dependency builder so a process never opens a second registry by accident.
 */

import { ProviderService } from "@freebootarr/core";

let shared: ProviderService | null = null;

export function defaultProviderService(): ProviderService {
  shared ??= new ProviderService();
  return shared;
}
