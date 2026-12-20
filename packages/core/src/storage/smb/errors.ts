/**
 * Refusals the SMB exchange understood and named, plus the status spelling
 * used in the sentence a caller sees.
 */

const STATUS_NAMES: ReadonlyMap<number, string> = new Map([
  [0xc0000022, "STATUS_ACCESS_DENIED"],
  [0xc000006d, "STATUS_LOGON_FAILURE"],
  [0xc00000cc, "STATUS_BAD_NETWORK_NAME"],
  [0xc000000d, "STATUS_INVALID_PARAMETER"],
  [0xc00000bb, "STATUS_NOT_SUPPORTED"],
  [0xc0000120, "STATUS_CANCELLED"],
  [0xc0000203, "STATUS_USER_SESSION_DELETED"],
]);

export function statusName(status: number): string {
  const value = status >>> 0;
  return STATUS_NAMES.get(value) ?? `0x${value.toString(16).padStart(8, "0")}`;
}

/** An answer the exchange cannot use, already in the caller's words. */
export class SmbRefusal extends Error {
  readonly failure: string;
  readonly detail: string;

  constructor(failure: string, detail: string) {
    super(detail);
    this.name = "SmbRefusal";
    this.failure = failure;
    this.detail = detail;
  }
}
