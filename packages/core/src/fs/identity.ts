/**
 * Turning a permission fact into a sentence somebody can act on.
 *
 * "Permission denied" names nobody. What a person needs is the pair: who the
 * server is, and who the folder expects — `this server runs as 1000:1000; the
 * folder is 2000:2000 mode 0770` says in one line that the answer is a group, and
 * which one. Both surfaces that report a permission problem (the setup
 * preflight and organise) say it the same way, so this is the one place that
 * decides how.
 */

/** The identity facts a refusal names; `FsPathDescription` carries all of them. */
export interface IdentityFacts {
  readonly ownerUid: number | null;
  readonly ownerGid: number | null;
  readonly mode: string | null;
  readonly serverUid: number | null;
  readonly serverGid: number | null;
}

/** "this server runs as 1000:1000; the folder is 2000:2000 mode 0770", or null. */
export function identitySentence(facts: IdentityFacts): string | null {
  const server =
    facts.serverUid === null || facts.serverGid === null
      ? null
      : `${facts.serverUid}:${facts.serverGid}`;
  const folder =
    facts.ownerUid === null || facts.ownerGid === null || facts.mode === null
      ? null
      : `${facts.ownerUid}:${facts.ownerGid} mode ${facts.mode}`;
  if (server === null && folder === null) return null;
  if (server === null) return `the folder is ${folder}`;
  if (folder === null) return `this server runs as ${server}`;
  return `this server runs as ${server}; the folder is ${folder}`;
}

/**
 * The actionable half of a read-only refusal, shared by every surface that
 * discovers the mount is read-only (setup, organise, import).
 */
export const READ_ONLY_GUIDANCE =
  "To make it writable, mount the share read-write (remove `ro` from the host mount, " +
  "or change a Docker Compose `:ro` mount to `:rw`), join the group that owns it, " +
  "or relax the folder's mode, then re-run Setup → Verify";

/**
 * Why a folder that can be read still cannot be written, and how to change it.
 *
 * A read-only library is a legitimate and safer arrangement — scanning,
 * adopting and every preview work — so the sentence explains the split rather
 * than declaring the folder broken, and names the three things that actually
 * grant write.
 */
export function readOnlySentence(facts: IdentityFacts): string {
  const identity = identitySentence(facts);
  const detail = identity === null ? "" : ` (${identity})`;
  return (
    `the library is read-only${detail}. Scanning, adopting and every preview work; ` +
    "organise and tag repair will refuse without write access, and imports that " +
    `place files here will refuse too. ${READ_ONLY_GUIDANCE}`
  );
}
