"use client";

import { useId, useState } from "react";

export function CopyText({ content, label, descriptionId }: {
  content: string;
  label: string;
  descriptionId?: string;
}) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(content);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }

  return (
    <>
      <button className="button ghost small" type="button" aria-describedby={descriptionId} onClick={() => void copy()}>{label}</button>
      {status === "copied" && <span className="small muted" role="status">Copied.</span>}
      {status === "failed" && <span className="field-error" role="alert">Couldn’t copy. Select the text in the preview to copy it manually.</span>}
    </>
  );
}

export function GeneratedFile({ file, downloadLabel = "Download" }: {
  file: { name: string; content: string };
  downloadLabel?: string;
}) {
  const id = useId();
  return (
    <div className="mount-guide-file">
      <details>
        <summary><code id={id}>{file.name}</code></summary>
        <pre className="code">{file.content}</pre>
      </details>
      <div className="mount-guide-file-actions">
        <CopyText content={file.content} label="Copy" descriptionId={id} />
        <a className="button ghost small" aria-describedby={id}
          href={`data:application/octet-stream;charset=utf-8,${encodeURIComponent(file.content)}`}
          download={file.name}>{downloadLabel}</a>
      </div>
    </div>
  );
}
