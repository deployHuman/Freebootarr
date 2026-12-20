/**
 * Every bound on what a stranger's SMB peer may make this process allocate or
 * read. One home so the frame reader, the RPC reassembler and the NDR decoder
 * agree on the same caps.
 */

/** A stranger's frame, a pipe reply and a share list are all bounded. */
export const MAX_SMB_FRAME_BYTES = 262_144;
export const MAX_READ_BYTES = 65_536;
export const MAX_RPC_STUB_BYTES = 262_144;
export const MAX_SHARE_ENTRIES = 4_096;
export const MAX_NDR_STRING_BYTES = 32_768;
export const MAX_DCE_FRAGMENTS = 64;
/** A request/response client has no reason to queue replies; a flood is refused. */
export const MAX_BUFFERED_FRAMES = 8;
