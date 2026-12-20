"use client";

import { useState, type ChangeEvent } from "react";
import { ApiError, apiJson, errorText } from "../../../lib/api";
import type { PluginInstallResult } from "../../../lib/types";
import { PLUGINS_PATH, stripRoot, type PickedFile } from "./pluginModel";

export interface PluginUploadState {
  picked: PickedFile[];
  pickError: string | null;
  uploading: boolean;
  uploadResult: PluginInstallResult | null;
  uploadError: string | null;
  pickFiles: (event: ChangeEvent<HTMLInputElement>) => Promise<void>;
  upload: () => Promise<void>;
  clear: () => void;
}

export function usePluginUpload(onUploaded: () => void): PluginUploadState {
  const [picked, setPicked] = useState<PickedFile[]>([]);
  const [pickError, setPickError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadResult, setUploadResult] = useState<PluginInstallResult | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  async function pickFiles(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    setPickError(null);
    setUploadError(null);
    setUploadResult(null);

    const files = Array.from(event.target.files ?? []);
    if (files.length === 0) {
      setPicked([]);
      return;
    }

    try {
      const read = await Promise.all(
        files.map(async (file) => ({
          raw: file.webkitRelativePath.length > 0 ? file.webkitRelativePath : file.name,
          size: file.size,
          content: await file.text(),
        })),
      );
      const paths = stripRoot(read.map((file) => file.raw));
      setPicked(
        read.map((file, index) => ({
          path: paths[index] ?? file.raw,
          size: file.size,
          content: file.content,
        })),
      );
    } catch (error) {
      setPickError(errorText(error));
      setPicked([]);
    }
  }

  async function upload(): Promise<void> {
    if (picked.length === 0) return;
    setUploading(true);
    setUploadError(null);
    setUploadResult(null);

    const files: Record<string, string> = {};
    for (const file of picked) files[file.path] = file.content;

    try {
      const result = await apiJson<PluginInstallResult>(PLUGINS_PATH, "POST", { files });
      setUploadResult(result);
      onUploaded();
    } catch (error) {
      setUploadError(
        error instanceof ApiError && error.details !== undefined
          ? `${error.message} (${JSON.stringify(error.details)})`
          : errorText(error),
      );
    } finally {
      setUploading(false);
    }
  }

  function clear(): void {
    setPicked([]);
    setUploadResult(null);
    setUploadError(null);
  }

  return { picked, pickError, uploading, uploadResult, uploadError, pickFiles, upload, clear };
}
