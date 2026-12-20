import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readJsonStoreFile } from "../../fs/json-file.js";
import type { WantedItem } from "../types.js";
import { parseWantedText, serializeWantedDocument } from "./codec.js";

export interface WantedStoreRevision {
  readonly revision: string;
  /** False when the file exists but its identity could not be read. */
  readonly verifiable: boolean;
}

export class WantedFileStore {
  readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  loadItems(): WantedItem[] {
    let text: string;
    try {
      text = readJsonStoreFile(this.file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new Error(
        `wanted store ${this.file} could not be read (${(error as Error).message}); ` +
          "refusing to start rather than silently resetting it",
      );
    }

    try {
      return parseWantedText(text);
    } catch (error) {
      throw new Error(
        `wanted store ${this.file} is corrupt: ${(error as Error).message}; ` +
          "refusing to start rather than silently resetting it",
      );
    }
  }

  commit(items: WantedItem[]): void {
    const directory = path.dirname(this.file);
    fs.mkdirSync(directory, { recursive: true });
    const temporary = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, serializeWantedDocument(items), {
        encoding: "utf8",
        mode: 0o600,
      });
      fs.renameSync(temporary, this.file);
    } catch (error) {
      try {
        fs.unlinkSync(temporary);
      } catch {
        // The rename failed before the temporary file could be removed.
      }
      throw error;
    }
  }

  revision(): WantedStoreRevision {
    try {
      const stats = fs.statSync(this.file, { bigint: true });
      return {
        revision:
          `v1:${stats.dev}:${stats.ino}:${stats.size}:` +
          `${stats.mtimeNs}:${stats.ctimeNs}`,
        verifiable: true,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { revision: "absent", verifiable: true };
      }
      return {
        revision: `unreadable:${(error as NodeJS.ErrnoException).code ?? "unknown"}`,
        verifiable: false,
      };
    }
  }
}
