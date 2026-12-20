/**
 * The transports a storage probe speaks: a pure decoder per wire format, and one
 * thin socket wrapper each.
 *
 * Every wrapper resolves an observation. A refusal, a timeout, a half-open
 * socket and a stranger's garbage are all answers a scan reports; none of them is
 * an exception. The one rejection is the caller's own abort — a timeout is "the
 * host did not answer", a cancel is "nobody is waiting for the answer any more".
 *
 * Every read is bounded: an HTTP body to 8 KiB, a UDP datagram to 2 KiB, a TCP
 * reply to 8 KiB. A probe must not be able to pull a large document out of a
 * stranger.
 *
 * **TLS verification is relaxed in exactly one place — `probeTlsCertificate`.**
 * It reads the peer certificate as evidence, never as trust: the connection
 * sends no credential, reads no file and carries no application traffic, and the
 * certificate names the vendor. A later provider connection keeps the shared
 * HTTP client's TLS rules; nothing here changes them.
 */

/*
 * The implementations live in the protocol siblings below; this module is the
 * explicit re-export surface the storage barrel and the scan import.
 */

export { decodeTlsNames, probeTlsCertificate } from "./transports-tls.js";
export { type NbstatName, decodeNbstatResponse, probeNbstat } from "./transports-netbios.js";
export { type MdnsAnswer, decodeMdnsResponse, probeMdnsServices } from "./transports-mdns.js";
export { decodePortmapperReply, decodeNfsExportReply, probeNfs } from "./transports-nfs.js";
export { type Smb2Negotiate, decodeSmb2Negotiate, probeSmbNegotiate } from "./transports-smb.js";
export { probeStorageHttp } from "./transports-http.js";
