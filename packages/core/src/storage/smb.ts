/**
 * Anonymous SMB share enumeration: an SMB2 session, the IPC$ pipe and `srvsvc`.
 *
 * `smbclient -L //host -N` lists the shares on the measured TrueNAS and Synology
 * appliances because both grant an anonymous session and answer
 * `NetrShareEnum`. This module reproduces that exchange with sockets and no
 * dependency: SMB2 `NEGOTIATE`, `SESSION_SETUP` with an anonymous NTLMSSP token,
 * `TREE_CONNECT` to `\\host\IPC$`, `CREATE` on the `srvsvc` named pipe, a
 * DCE/RPC bind to the SRVSVC interface and `NetrShareEnum` (opnum 15) at level 1.
 *
 * What it does not do, and the scan relies on it:
 *
 * - It never sends a credential. The NTLMSSP authenticate message carries an
 *   empty domain and user, zero-length LM and NT responses and the anonymous
 *   negotiate flag; that is a public session, not a login. No password, hash or
 *   account name is read from anywhere.
 * - A server that refuses the public session is a refusal. It is never retried
 *   with a guessed or configured credential, and a refusal never becomes an
 *   empty share list that looks like data.
 * - It reads no file and mounts nothing. The one thing it asks for is the share
 *   list. Every read is bounded, and the whole exchange shares one timer that is
 *   cleared when the socket is disposed.
 *
 * Every failure resolves an observation; the one rejection is the caller's own
 * abort, matching the storage transports.
 */

import { abortReason } from "./errors.js";
import { SmbRefusal } from "./smb/errors.js";
import { SmbSession } from "./smb/session.js";
import type { SmbSharesObservation } from "./smb/types.js";

export type { DceBindAck, DceReply } from "./smb/dce.js";
export { decodeDceBindAck, decodeDceReply, decodeShareEnum1 } from "./smb/dce.js";
export type { SmbShare, SmbSharesObservation } from "./smb/types.js";

const SMB_PORT = 445;

/* -------------------------------------------------------------------------- */
/* Public entry point                                                          */
/* -------------------------------------------------------------------------- */

/**
 * List a host's shares over an anonymous SMB2 session.
 *
 * Resolves `open: false` when the port refused or timed out, and `open: true`
 * with an empty list and a sentence when the protocol refused the public
 * session. It never retries with a credential and never throws except on the
 * caller's abort.
 */
export async function listSmbSharesAnonymous(
  host: string,
  timeoutMs: number,
  signal?: AbortSignal,
  /** Test-only override; the scan always uses 445. */
  port: number = SMB_PORT,
): Promise<SmbSharesObservation> {
  signal?.throwIfAborted();
  const session = new SmbSession(host, port, timeoutMs, signal);
  try {
    await session.open();
    await session.negotiate();
    await session.authenticateAnonymous();
    await session.treeConnect(`\\\\${host}\\IPC$`);
    await session.openPipe("srvsvc");
    await session.rpcBind();
    const shares = await session.netrShareEnum();
    await session.closePipe();
    return { open: true, shares };
  } catch (error) {
    if (signal?.aborted === true) throw abortReason(signal);
    if (error instanceof SmbRefusal) {
      return {
        open: session.isConnected,
        shares: [],
        failure: error.failure,
        detail: error.detail,
      };
    }
    return {
      open: session.isConnected,
      shares: [],
      failure: "unreadable",
      detail: "the SMB exchange could not be read",
    };
  } finally {
    session.dispose();
    signal?.throwIfAborted();
  }
}
