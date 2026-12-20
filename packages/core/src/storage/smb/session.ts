/**
 * The socket side of one anonymous SMB2 exchange, from TCP connect to the
 * srvsvc reply. One timer and one abort listener bound the whole exchange.
 */

import { createConnection, type Socket } from "node:net";

import { abortReason, failureCode } from "../errors.js";
import {
  DCE_PTYPE_BIND_ACK,
  DCE_PTYPE_FAULT,
  DCE_PTYPE_RESPONSE,
  NETR_SHARE_ENUM_OPNUM,
  dceBind,
  dceRequest,
  decodeDceBindAck,
  decodeDceReply,
  decodeShareEnum1,
  encodeNetrShareEnumRequest,
} from "./dce.js";
import { SmbRefusal, statusName } from "./errors.js";
import {
  MAX_BUFFERED_FRAMES,
  MAX_DCE_FRAGMENTS,
  MAX_READ_BYTES,
  MAX_RPC_STUB_BYTES,
  MAX_SMB_FRAME_BYTES,
} from "./limits.js";
import {
  ntlmsspAuthenticateAnonymous,
  ntlmsspNegotiate,
  spnegoNegTokenInit,
  spnegoNegTokenResp,
} from "./ntlm.js";
import {
  SMB2_COMMAND_CLOSE,
  SMB2_COMMAND_CREATE,
  SMB2_COMMAND_NEGOTIATE,
  SMB2_COMMAND_READ,
  SMB2_COMMAND_SESSION_SETUP,
  SMB2_COMMAND_TREE_CONNECT,
  SMB2_COMMAND_WRITE,
  SMB2_DIALECT_VALUES,
  SMB2_HEADER_BYTES,
  SMB2_NEGOTIATE_SIGNING_REQUIRED,
  SMB2_STATUS_MORE_PROCESSING_REQUIRED,
  SMB2_STATUS_PENDING,
  SMB2_STATUS_SUCCESS,
  closeBody,
  createBody,
  decodeSmb2Response,
  negotiateBody,
  readBody,
  sessionSetupBody,
  smb2Frame,
  treeConnectBody,
  writeBody,
  type Smb2Response,
} from "./smb2.js";
import type { SmbShare } from "./types.js";

/* -------------------------------------------------------------------------- */
/* The exchange                                                               */
/* -------------------------------------------------------------------------- */

interface FrameWaiter {
  resolve(frame: Buffer): void;
  reject(error: unknown): void;
}

interface ConnectWaiter {
  resolve(): void;
  reject(error: unknown): void;
}

/**
 * One SMB2 connection, from the TCP socket to the `srvsvc` reply.
 *
 * The class owns the single timeout: it starts when the connection is made and
 * destroys the socket when it fires, so a server that answers one step and then
 * stalls cannot stretch the exchange. Every method either resolves what the
 * protocol gave or rejects `SmbRefusal`; nothing here throws a socket error.
 */
export class SmbSession {
  private socket: Socket | null = null;
  private received = Buffer.alloc(0);
  private frames: Buffer[] = [];
  private frameWaiter: FrameWaiter | null = null;
  private connectWaiter: ConnectWaiter | null = null;
  private failure: { readonly code: string; readonly detail: string } | null = null;
  private aborted = false;
  private connected = false;
  private messageId = 0n;
  private sessionId = 0n;
  private treeId = 0;
  private fileId: Buffer | null = null;
  private maxReadBytes = MAX_READ_BYTES;
  private rpcCallId = 1;
  private readonly deadline: ReturnType<typeof setTimeout>;
  private readonly onAbort: () => void;
  private readonly host: string;
  private readonly port: number;
  private readonly signal: AbortSignal | undefined;

  constructor(
    host: string,
    port: number,
    timeoutMs: number,
    signal: AbortSignal | undefined,
  ) {
    this.host = host;
    this.port = port;
    this.signal = signal;
    this.onAbort = (): void => {
      this.aborted = true;
      this.fail("aborted", "the caller aborted the SMB exchange");
    };
    this.deadline = setTimeout(() => {
      this.fail("timeout", "the SMB exchange did not finish inside the timeout");
    }, Math.max(1, timeoutMs));
    this.deadline.unref();
    signal?.addEventListener("abort", this.onAbort, { once: true });
  }

  get isConnected(): boolean {
    return this.connected;
  }

  open(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (this.aborted) {
        reject(abortReason(this.signal));
        return;
      }
      this.connectWaiter = { resolve, reject };
      let socket: Socket;
      try {
        socket = createConnection({ host: this.host, port: this.port });
      } catch (error) {
        this.fail(failureCode(error), "the SMB connection could not be opened");
        return;
      }
      this.socket = socket;
      socket.on("data", (chunk: Buffer) => this.onData(chunk));
      socket.once("connect", () => {
        this.connected = true;
        this.takeConnectWaiter()?.resolve();
      });
      socket.on("error", (error: Error) => {
        const code = failureCode(error);
        this.fail(code, `the SMB connection failed (${code})`);
      });
      socket.once("close", () => this.fail("closed", "the SMB connection closed"));
      socket.once("end", () => this.fail("closed", "the SMB connection closed"));
    });
  }

  dispose(): void {
    clearTimeout(this.deadline);
    this.signal?.removeEventListener("abort", this.onAbort);
    this.socket?.destroy();
    this.socket = null;
  }

  async negotiate(): Promise<void> {
    const response = await this.call(SMB2_COMMAND_NEGOTIATE, negotiateBody(), "SMB2 NEGOTIATE");
    if (response.status !== SMB2_STATUS_SUCCESS) {
      throw new SmbRefusal(
        "refused",
        `the SMB2 NEGOTIATE was refused (${statusName(response.status)})`,
      );
    }
    const body = response.body;
    if (body.length < 64) {
      throw new SmbRefusal("unreadable", "the SMB2 NEGOTIATE reply was short");
    }
    const securityMode = body.readUInt16LE(2);
    if ((securityMode & SMB2_NEGOTIATE_SIGNING_REQUIRED) !== 0) {
      // Signing an anonymous session would need a key this client does not have;
      // the plan calls that a refusal with a sentence, not a failed scan.
      throw new SmbRefusal(
        "refused",
        "the server requires SMB signing; no anonymous session was attempted",
      );
    }
    const dialect = body.readUInt16LE(4);
    if (!SMB2_DIALECT_VALUES.includes(dialect)) {
      throw new SmbRefusal(
        "refused",
        `the server chose an SMB2 dialect this client did not offer (0x${dialect.toString(16)})`,
      );
    }
    const maxRead = body.readUInt32LE(32);
    if (maxRead > 0) this.maxReadBytes = Math.min(maxRead, MAX_READ_BYTES);
  }

  async authenticateAnonymous(): Promise<void> {
    let response = await this.call(
      SMB2_COMMAND_SESSION_SETUP,
      sessionSetupBody(spnegoNegTokenInit(ntlmsspNegotiate())),
      "SMB2 SESSION_SETUP",
    );
    if (response.status === SMB2_STATUS_SUCCESS) {
      this.sessionId = response.sessionId;
      return;
    }
    if (response.status !== SMB2_STATUS_MORE_PROCESSING_REQUIRED) {
      throw new SmbRefusal(
        "refused",
        `the server refused an anonymous SMB session (${statusName(response.status)})`,
      );
    }
    this.sessionId = response.sessionId;
    response = await this.call(
      SMB2_COMMAND_SESSION_SETUP,
      sessionSetupBody(spnegoNegTokenResp(ntlmsspAuthenticateAnonymous())),
      "SMB2 SESSION_SETUP",
    );
    if (response.status === SMB2_STATUS_MORE_PROCESSING_REQUIRED) {
      // A server that wants the empty final token before it completes the
      // anonymous session; sending it repeats no credential.
      response = await this.call(
        SMB2_COMMAND_SESSION_SETUP,
        sessionSetupBody(Buffer.alloc(0)),
        "SMB2 SESSION_SETUP",
      );
    }
    if (response.status !== SMB2_STATUS_SUCCESS) {
      throw new SmbRefusal(
        "refused",
        `the server refused an anonymous SMB session (${statusName(response.status)})`,
      );
    }
    this.sessionId = response.sessionId;
  }

  async treeConnect(path: string): Promise<void> {
    const response = await this.call(
      SMB2_COMMAND_TREE_CONNECT,
      treeConnectBody(path),
      "SMB2 TREE_CONNECT",
    );
    if (response.status !== SMB2_STATUS_SUCCESS) {
      throw new SmbRefusal(
        "refused",
        `the server refused a connection to IPC$ (${statusName(response.status)})`,
      );
    }
    this.treeId = response.treeId;
  }

  async openPipe(name: string): Promise<void> {
    const response = await this.call(SMB2_COMMAND_CREATE, createBody(name), "SMB2 CREATE");
    if (response.status !== SMB2_STATUS_SUCCESS) {
      throw new SmbRefusal(
        "refused",
        `the server refused the ${name} pipe (${statusName(response.status)})`,
      );
    }
    // The file id is the last 16 bytes of the 80-byte CREATE response body.
    const body = response.body;
    if (body.length < 80) {
      throw new SmbRefusal("unreadable", `the ${name} pipe reply carried no file id`);
    }
    this.fileId = Buffer.from(body.subarray(64, 80));
  }

  async closePipe(): Promise<void> {
    const fileId = this.fileId;
    if (fileId === null) return;
    this.fileId = null;
    try {
      await this.call(SMB2_COMMAND_CLOSE, closeBody(fileId), "SMB2 CLOSE");
    } catch {
      // The exchange is over either way; a close is politeness, not evidence.
    }
  }

  async rpcBind(): Promise<void> {
    const callId = this.rpcCallId;
    this.rpcCallId += 1;
    await this.pipeWrite(dceBind(callId));
    const reply = decodeDceReply(await this.readDceMessage());
    if (reply === null || reply.ptype !== DCE_PTYPE_BIND_ACK) {
      throw new SmbRefusal("unreadable", "the srvsvc bind was not answered with a bind ack");
    }
    const ack = decodeDceBindAck(reply.stub);
    if (ack === null) {
      throw new SmbRefusal("unreadable", "the srvsvc bind ack was malformed");
    }
    if (!ack.accepted) {
      throw new SmbRefusal("refused", "the server refused the srvsvc DCE/RPC bind");
    }
  }

  async netrShareEnum(): Promise<readonly SmbShare[]> {
    const callId = this.rpcCallId;
    this.rpcCallId += 1;
    await this.pipeWrite(dceRequest(callId, NETR_SHARE_ENUM_OPNUM, encodeNetrShareEnumRequest()));
    const reply = decodeDceReply(await this.readDceMessage());
    if (reply === null) {
      throw new SmbRefusal("unreadable", "the srvsvc reply was not a DCE/RPC message");
    }
    if (reply.callId !== callId) {
      throw new SmbRefusal("unreadable", "the srvsvc reply carried another call id");
    }
    if (reply.ptype === DCE_PTYPE_FAULT) {
      const status = reply.stub.length >= 4 ? reply.stub.readUInt32LE(0) : 0;
      throw new SmbRefusal(
        "refused",
        `srvsvc refused the share enumeration (DCE fault 0x${(status >>> 0).toString(16)})`,
      );
    }
    if (reply.ptype !== DCE_PTYPE_RESPONSE) {
      throw new SmbRefusal("unreadable", "the srvsvc reply was not a DCE/RPC response");
    }
    const shares = decodeShareEnum1(reply.stub);
    if (shares === null) {
      throw new SmbRefusal("unreadable", "the srvsvc reply did not carry a level-1 share list");
    }
    return shares;
  }

  private call(command: number, body: Buffer, what: string): Promise<Smb2Response> {
    return (async (): Promise<Smb2Response> => {
      const messageId = this.messageId;
      this.messageId += 1n;
      await this.write(smb2Frame(command, messageId, this.sessionId, this.treeId, body));
      let response = decodeSmb2Response(await this.nextFrame());
      for (let pending = 0; response !== null && response.status === SMB2_STATUS_PENDING; pending += 1) {
        if (pending >= 4) break;
        response = decodeSmb2Response(await this.nextFrame());
      }
      if (response === null) {
        throw new SmbRefusal("unreadable", `${what}: the reply was not an SMB2 message`);
      }
      if (response.command !== command) {
        throw new SmbRefusal("unreadable", `${what}: the reply was for another command`);
      }
      return response;
    })();
  }

  private write(frame: Buffer): Promise<void> {
    const socket = this.socket;
    if (this.failure !== null) {
      return Promise.reject(new SmbRefusal(this.failure.code, this.failure.detail));
    }
    if (socket === null || !socket.writable) {
      return Promise.reject(new SmbRefusal("closed", "the SMB connection is not writable"));
    }
    return new Promise<void>((resolve, reject) => {
      socket.write(frame, (error) => {
        if (error === undefined || error === null) {
          resolve();
          return;
        }
        reject(new SmbRefusal(failureCode(error), "the SMB request could not be sent"));
      });
    });
  }

  private nextFrame(): Promise<Buffer> {
    const queued = this.frames.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    if (this.failure !== null) {
      if (this.aborted) return Promise.reject(abortReason(this.signal));
      return Promise.reject(new SmbRefusal(this.failure.code, this.failure.detail));
    }
    return new Promise<Buffer>((resolve, reject) => {
      this.frameWaiter = { resolve, reject };
    });
  }

  private onData(chunk: Buffer): void {
    if (this.failure !== null) return;
    this.received = Buffer.concat([this.received, chunk]);
    while (this.received.length >= 4) {
      const header = this.received.readUInt32BE(0);
      const type = header >>> 24;
      const length = header & 0x00ffffff;
      if (type !== 0) {
        this.fail("unreadable", "the SMB socket answered with a non-session frame");
        return;
      }
      if (length > MAX_SMB_FRAME_BYTES) {
        this.fail("body-over-cap", "the SMB reply exceeded the frame cap");
        return;
      }
      if (this.received.length < 4 + length) return;
      const frame = this.received.subarray(4, 4 + length);
      this.received = this.received.subarray(4 + length);
      const waiter = this.frameWaiter;
      this.frameWaiter = null;
      if (waiter === null) {
        if (this.frames.length >= MAX_BUFFERED_FRAMES) {
          this.fail("body-over-cap", "the SMB peer sent more replies than the exchange can queue");
          return;
        }
        this.frames.push(frame);
      } else {
        waiter.resolve(frame);
      }
    }
  }

  private fail(code: string, detail: string): void {
    if (this.failure !== null) return;
    this.failure = { code, detail };
    const connect = this.takeConnectWaiter();
    connect?.reject(new SmbRefusal(code, detail));
    const frame = this.frameWaiter;
    this.frameWaiter = null;
    frame?.reject(this.aborted ? abortReason(this.signal) : new SmbRefusal(code, detail));
    this.socket?.destroy();
  }

  private takeConnectWaiter(): ConnectWaiter | null {
    const waiter = this.connectWaiter;
    this.connectWaiter = null;
    return waiter;
  }

  private async pipeWrite(data: Buffer): Promise<void> {
    const fileId = this.fileId;
    if (fileId === null) throw new SmbRefusal("closed", "the srvsvc pipe is not open");
    if (data.length > MAX_RPC_STUB_BYTES) {
      throw new SmbRefusal("body-over-cap", "the srvsvc request exceeded the stub cap");
    }
    const response = await this.call(
      SMB2_COMMAND_WRITE,
      writeBody(fileId, data, 0),
      "SMB2 WRITE",
    );
    if (response.status !== SMB2_STATUS_SUCCESS) {
      throw new SmbRefusal(
        "refused",
        `the srvsvc pipe write was refused (${statusName(response.status)})`,
      );
    }
    if (response.body.length >= 8) {
      const written = response.body.readUInt32LE(4);
      if (written !== data.length) {
        throw new SmbRefusal("unreadable", "the srvsvc pipe accepted a partial write");
      }
    }
  }

  /** One pipe message, following `DataRemaining` across reads inside the cap. */
  private async pipeRead(): Promise<Buffer> {
    const fileId = this.fileId;
    if (fileId === null) throw new SmbRefusal("closed", "the srvsvc pipe is not open");
    const chunks: Buffer[] = [];
    let total = 0;
    for (let round = 0; round < 8; round += 1) {
      const response = await this.call(
        SMB2_COMMAND_READ,
        readBody(fileId, this.maxReadBytes),
        "SMB2 READ",
      );
      if (response.status !== SMB2_STATUS_SUCCESS) {
        throw new SmbRefusal(
          "refused",
          `the srvsvc pipe read was refused (${statusName(response.status)})`,
        );
      }
      const body = response.body;
      if (body.length < 16) {
        throw new SmbRefusal("unreadable", "the srvsvc pipe read reply was short");
      }
      const dataOffset = body.readUInt8(2);
      const dataLength = body.readUInt32LE(4);
      const remaining = body.readUInt32LE(8);
      const start = dataOffset - SMB2_HEADER_BYTES;
      if (start < 16 || start + dataLength > body.length) {
        throw new SmbRefusal("unreadable", "the srvsvc pipe read carried no usable data");
      }
      if (total + dataLength > MAX_RPC_STUB_BYTES) {
        throw new SmbRefusal("body-over-cap", "the srvsvc reply exceeded the stub cap");
      }
      chunks.push(body.subarray(start, start + dataLength));
      total += dataLength;
      if (remaining === 0 || dataLength === 0) break;
    }
    return Buffer.concat(chunks);
  }

  private async readDceMessage(): Promise<Buffer> {
    let pending = Buffer.alloc(0);
    for (let round = 0; round < MAX_DCE_FRAGMENTS; round += 1) {
      const chunk = await this.pipeRead();
      if (chunk.length === 0) {
        throw new SmbRefusal("closed", "the srvsvc pipe closed without a reply");
      }
      pending = Buffer.concat([pending, chunk]);
      if (pending.length > MAX_RPC_STUB_BYTES) {
        throw new SmbRefusal("body-over-cap", "the srvsvc reply exceeded the stub cap");
      }
      if (decodeDceReply(pending) !== null) return pending;
    }
    throw new SmbRefusal("unreadable", "the srvsvc reply never formed a complete DCE/RPC chain");
  }
}
