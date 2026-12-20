import { randomUUID } from "node:crypto";

/**
 * A multipart form with text fields and one file. qBittorrent accepts a
 * `.torrent` on `torrents/add`; the boundary is random so a filename can never
 * collide with it.
 */
export function multipartForm(
  fields: Readonly<Record<string, string>>,
  file: {
    readonly field: string;
    readonly filename: string;
    readonly contentType: string;
    readonly bytes: Uint8Array;
  },
): { body: Uint8Array; headers: Record<string, string> } {
  const boundary = `----freebootarr-${randomUUID()}`;
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(
      encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    );
  }
  const safeName = file.filename.replace(/["\r\n]/g, "_");
  chunks.push(
    encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${safeName}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
    ),
  );
  chunks.push(file.bytes);
  chunks.push(encoder.encode(`\r\n--${boundary}--\r\n`));

  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    body,
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}
