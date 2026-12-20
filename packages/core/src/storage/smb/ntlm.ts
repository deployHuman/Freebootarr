/**
 * NTLMSSP and SPNEGO encoders for an anonymous session: the negotiate token
 * names no user and the authenticate token carries empty fields and the
 * ANONYMOUS flag, exactly the token `smbclient -N` sends.
 */

import { randomBytes } from "node:crypto";

const NTLMSSP_SIGNATURE = Buffer.from("4e544c4d53535000", "hex");
const NTLMSSP_TYPE_ONE = 1;
const NTLMSSP_TYPE_THREE = 3;
/** Version 6.1, build 0, NTLMSSP revision 15 — what Samba's client sends. */
const NTLMSSP_VERSION = Buffer.from([0x06, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0f]);
/**
 * UNICODE, REQUEST_TARGET, SIGN, NTLM, ALWAYS_SIGN, EXTENDED_SESSIONSECURITY,
 * VERSION, 128 and KEY_EXCH. The authenticate message swaps in ANONYMOUS and
 * drops EXTENDED_SESSIONSECURITY, which is exactly the token `-N` sends.
 */
const NTLMSSP_NEGOTIATE_FLAGS = 0x62088215;
const NTLMSSP_ANONYMOUS_FLAGS = 0x62008a15;
const SPNEGO_OID = Buffer.from("2b0601050502", "hex");
const NTLMSSP_OID = Buffer.from("2b06010401823702020a", "hex");

/* -------------------------------------------------------------------------- */
/* NTLMSSP and SPNEGO                                                          */
/* -------------------------------------------------------------------------- */

/** A DER tag with a definite length; the payloads here are all short. */
function der(tag: number, content: Buffer): Buffer {
  const length = content.length;
  if (length < 0x80) return Buffer.concat([Buffer.from([tag, length]), content]);
  const bytes: number[] = [];
  for (let value = length; value > 0; value = Math.floor(value / 256)) bytes.unshift(value & 0xff);
  return Buffer.concat([Buffer.from([tag, 0x80 | bytes.length, ...bytes]), content]);
}

/**
 * The NTLMSSP negotiate message: no domain and no workstation, only the flags
 * and a version. It names no user; it asks what the server supports.
 */
export function ntlmsspNegotiate(): Buffer {
  const message = Buffer.alloc(40);
  NTLMSSP_SIGNATURE.copy(message, 0);
  message.writeUInt32LE(NTLMSSP_TYPE_ONE, 8);
  message.writeUInt32LE(NTLMSSP_NEGOTIATE_FLAGS, 12);
  // DomainNameFields and WorkstationFields: empty, at the end of the message.
  message.writeUInt32LE(40, 20);
  message.writeUInt32LE(40, 28);
  NTLMSSP_VERSION.copy(message, 32);
  return message;
}

/**
 * The authenticate message for a public session: empty domain, empty user, a
 * zero-length LM response and a zero-length NT response. The ANONYMOUS flag is
 * what turns it into "no credential", which is the token `-N` sends.
 *
 * A session key and a zeroed MIC are laid out where the protocol expects them
 * even though neither can authenticate anything: Samba's parser validates the
 * shape of an authenticate message with `KEY_EXCH` set against the field
 * lengths, and measured against the TrueNAS it refuses a shorter token with
 * `STATUS_INVALID_PARAMETER`. The key is random and unused; the MIC is zero
 * because an anonymous message has no challenge response to bind it to.
 */
export function ntlmsspAuthenticateAnonymous(): Buffer {
  // The version and the MIC fill the fixed part up to 88; the session key is
  // the only payload, and every field points at it the way Samba's client does.
  const payload = 64 + NTLMSSP_VERSION.length + 16;
  const message = Buffer.alloc(payload + 16);
  NTLMSSP_SIGNATURE.copy(message, 0);
  message.writeUInt32LE(NTLMSSP_TYPE_THREE, 8);
  // LM, NT, domain, user and workstation are empty; the session key is 16 bytes.
  for (let offset = 12; offset < 60; offset += 8) {
    const length = offset === 52 ? 16 : 0;
    message.writeUInt16LE(length, offset);
    message.writeUInt16LE(length, offset + 2);
    message.writeUInt32LE(payload, offset + 4);
  }
  message.writeUInt32LE(NTLMSSP_ANONYMOUS_FLAGS, 60);
  NTLMSSP_VERSION.copy(message, 64);
  // The MIC at 72 stays zero: there is no challenge response to bind it to.
  // The session key at 88 is random only so it is not a constant.
  randomBytes(16).copy(message, payload);
  return message;
}

export function spnegoNegTokenInit(token: Buffer): Buffer {
  const mechTypes = der(0xa0, der(0x30, der(0x06, NTLMSSP_OID)));
  const mechToken = der(0xa2, der(0x04, token));
  const negotiation = der(0x30, Buffer.concat([mechTypes, mechToken]));
  return der(0x60, Buffer.concat([der(0x06, SPNEGO_OID), der(0xa0, negotiation)]));
}

export function spnegoNegTokenResp(token: Buffer): Buffer {
  return der(0xa1, der(0x30, der(0xa2, der(0x04, token))));
}
