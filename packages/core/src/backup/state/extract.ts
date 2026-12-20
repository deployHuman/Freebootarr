/** Incremental payload extractor: manifest line followed by the declared file bytes. */

import fsp from "node:fs/promises";
import path from "node:path";
import { BYTES_PER_MB, CONFIG } from "../../config/index.js";
import { parseManifestLine } from "./manifest.js";
import { BackupStateError, type StateArchiveFileEntry, type StateArchiveManifest } from "./types.js";

type FileHandle = Awaited<ReturnType<typeof fsp.open>>;

export class PayloadExtractor {
  readonly #payloadDir: string;
  readonly #maxUncompressed: number;
  manifest: StateArchiveManifest | null = null;
  #buffer: Buffer = Buffer.alloc(0);
  #index = 0;
  #handle: FileHandle | null = null;
  #current: StateArchiveFileEntry | null = null;
  #currentPath: string | null = null;
  #remaining = 0;
  #received = 0;

  constructor(payloadDir: string) {
    this.#payloadDir = payloadDir;
    this.#maxUncompressed = CONFIG.backup.maxRestoreUncompressedMb.default * BYTES_PER_MB;
  }

  async consume(chunk: Buffer): Promise<void> {
    if (chunk.length === 0) return;
    this.#buffer =
      this.#buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.#buffer, chunk]);
    if (this.manifest === null) {
      const newline = this.#buffer.indexOf(0x0a);
      if (newline === -1) {
        if (this.#buffer.length > CONFIG.backup.maxManifestBytes.default) {
          throw new BackupStateError("too-large", "the state archive manifest is too large");
        }
        return;
      }
      if (newline > CONFIG.backup.maxManifestBytes.default) {
        throw new BackupStateError("too-large", "the state archive manifest is too large");
      }
      const line = Buffer.from(this.#buffer.subarray(0, newline));
      this.#buffer = this.#buffer.subarray(newline + 1);
      this.manifest = parseManifestLine(line);
      await this.#drainZeroSized();
    }

    while (this.#buffer.length > 0) {
      const manifest = this.manifest;
      if (manifest === null) throw new BackupStateError("invalid", "internal manifest state is missing");
      if (this.#index >= manifest.files.length) {
        throw new BackupStateError("invalid", "the state archive contains bytes beyond its manifest");
      }
      if (this.#handle === null) {
        const file = manifest.files[this.#index] as StateArchiveFileEntry;
        await this.#open(file);
        if (file.size === 0) {
          await this.#finishFile();
          await this.#drainZeroSized();
          continue;
        }
      }
      const take = Math.min(this.#buffer.length, this.#remaining);
      const slice = this.#buffer.subarray(0, take);
      let offset = 0;
      while (offset < take) {
        const result = await (this.#handle as FileHandle).write(slice, offset, take - offset, null);
        if (result.bytesWritten <= 0) {
          throw new BackupStateError("io", "could not write a staged restore file");
        }
        offset += result.bytesWritten;
      }
      this.#buffer = this.#buffer.subarray(take);
      this.#received += take;
      this.#remaining -= take;
      if (this.#received > this.#maxUncompressed) {
        throw new BackupStateError(
          "too-large",
          `the state archive expands beyond ${this.#maxUncompressed} bytes`,
        );
      }
      if (this.#remaining === 0) {
        await this.#finishFile();
        await this.#drainZeroSized();
      }
    }
  }

  async finish(): Promise<void> {
    if (this.manifest === null) {
      throw new BackupStateError("invalid", "the state archive payload has no manifest");
    }
    await this.#drainZeroSized();
    if (this.#handle !== null) {
      throw new BackupStateError("invalid", "the state archive ends inside a file");
    }
    if (this.#buffer.length > 0) {
      throw new BackupStateError("invalid", "the state archive has trailing bytes");
    }
    if (this.#index !== this.manifest.files.length) {
      throw new BackupStateError("invalid", "the state archive ends before all declared files");
    }
  }

  async dispose(): Promise<void> {
    if (this.#handle !== null) {
      try {
        await this.#handle.close();
      } catch {
        // The staging directory is removed after this.
      }
      this.#handle = null;
    }
  }

  async #drainZeroSized(): Promise<void> {
    const manifest = this.manifest;
    if (manifest === null) return;
    while (
      this.#handle === null &&
      this.#index < manifest.files.length &&
      (manifest.files[this.#index] as StateArchiveFileEntry).size === 0
    ) {
      await this.#open(manifest.files[this.#index] as StateArchiveFileEntry);
      await this.#finishFile();
    }
  }

  #resolve(relative: string): string {
    const full = path.resolve(this.#payloadDir, ...relative.split("/"));
    const rel = path.relative(this.#payloadDir, full);
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new BackupStateError("invalid", `the archive path ${relative} escapes the restore directory`);
    }
    return full;
  }

  async #open(file: StateArchiveFileEntry): Promise<void> {
    const full = this.#resolve(file.path);
    await fsp.mkdir(path.dirname(full), { recursive: true, mode: 0o700 });
    this.#current = file;
    this.#currentPath = full;
    this.#remaining = file.size;
    this.#handle = await fsp.open(full, "w", 0o600);
  }

  async #finishFile(): Promise<void> {
    if (this.#handle === null || this.#current === null || this.#currentPath === null) {
      throw new BackupStateError("invalid", "internal restore file state is missing");
    }
    await this.#handle.close();
    this.#handle = null;
    try {
      await fsp.chmod(this.#currentPath, this.#current.mode);
    } catch {
      // Permission restoration is best-effort on filesystems that cannot hold it.
    }
    try {
      const seconds = this.#current.mtimeMs / 1000;
      await fsp.utimes(this.#currentPath, seconds, seconds);
    } catch {
      // mtime restoration is best-effort.
    }
    this.#index += 1;
    this.#current = null;
    this.#currentPath = null;
    this.#remaining = 0;
  }
}
