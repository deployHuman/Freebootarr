import { promises as fs } from "node:fs";
import path from "node:path";
import {
  extractUnpacked,
  freeBytesAt,
  isPlannableFile,
  loggerFor,
  messageOf,
  packedRelease,
  planUnpack,
  unpackLimitsFromConfig,
  unpackSpaceMarginBytes,
  unpackSpaceRefusal,
  type ArchiveTool,
  type ImportCandidate,
  type ImportRefusalReport,
  type ImportRequest,
} from "@freebootarr/core";

export interface UnpackedRequest {
  readonly request: ImportRequest;
  readonly refusals: readonly ImportRefusalReport[];
  readonly root: string | null;
}

/** Uncompressed bytes a listing will write; a directory costs nothing. */
function sumBytes(values: Iterable<number>): number {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

/**
 * The files one reader produced that the planner may place, named against the
 * folder they were extracted into. Both readers answer the same shape, so this
 * runs once for either — the archive's own names decide, not the reader.
 */
function plannableFiles(
  files: readonly { readonly relativeName: string; readonly sizeBytes: number }[],
  staging: string,
): ImportCandidate[] {
  const kept: ImportCandidate[] = [];
  for (const file of files) {
    if (!isPlannableFile(file.relativeName)) continue;
    kept.push({
      sourcePath: path.join(staging, file.relativeName),
      relativeName: file.relativeName,
      sizeBytes: file.sizeBytes,
    });
  }
  return kept;
}

/**
 * Unpack a packed release before anything plans it.
 *
 * A download that holds no media file and at least one archive is the shape a
 * scene release has: the downloader wrote a container and the content is
 * inside it. Extraction happens beside the download, into a folder this
 * attempt creates and removes, so every source the planner reads is still
 * under the download root it was given and the downloader's own files are
 * never touched.
 *
 * A dry run writes nothing, so it answers with one `archive-required` refusal
 * per archive rather than a plan it did not compute. That is a refusal an
 * operator can read: the file is not "not a media file", it is a container
 * that an apply will open.
 */
export async function unpackPackedRelease(
  request: ImportRequest,
  dryRun: boolean,
  resolveTool: () => Promise<ArchiveTool | null>,
): Promise<UnpackedRequest> {
  const packed = packedRelease(request.files);
  if (!packed.packed) return { request, refusals: [], root: null };

  if (dryRun) {
    return {
      request: { ...request, files: [] },
      root: null,
      refusals: packed.archives.map(
        (archive): ImportRefusalReport => ({
          path: archive,
          code: "archive-required",
          message: `"${archive}" holds the release and no media file sits beside it; an apply unpacks it into a temporary folder next to the download, and a dry run writes nothing`,
        }),
      ),
    };
  }

  const started = Date.now();
  const log = loggerFor("import.unpack");
  const root = await fs.mkdtemp(path.join(request.downloadRoot, ".freebootarr-unpack-"));
  const content = path.join(root, "content");
  await fs.mkdir(content, { recursive: true });
  const limits = unpackLimitsFromConfig();
  const margin = unpackSpaceMarginBytes();
  const tool = await resolveTool();
  const refusals: ImportRefusalReport[] = [];
  const unpacked: ImportCandidate[] = [];

  // One folder per set, because a listing verified against a folder must not
  // see another set's files; everything is moved into `content` afterwards, so
  // the planner still reads one root with the archive's own names inside it.
  for (const [index, archive] of packed.archives.entries()) {
    const staging = path.join(root, `set-${index}`);
    const plan = await planUnpack(archive, limits);

    if (plan.kind === "zip") {
      log.debug("release opened", { archive, via: "builtin" });
      const space = unpackSpaceRefusal(
        archive,
        sumBytes(plan.entries.map((entry) => entry.uncompressedSize)),
        await freeBytesAt(root),
        margin,
      );
      if (space !== null) {
        refusals.push(space);
        continue;
      }
      const extraction = await extractUnpacked(plan, staging, limits);
      refusals.push(...plan.refusals, ...extraction.refusals);
      unpacked.push(...plannableFiles(extraction.extracted, staging));
      continue;
    }

    // The built-in reader said no. That is not the end of the story when an
    // external tool is configured: 7-Zip reads the formats this process cannot
    // (7z, compressed or solid RAR, bzip2, xz) and also the ZIP shapes the
    // built-in reader refuses (zip64, zip with an exotic method).
    if (tool === null) {
      log.warn("release refused", { archive, codes: [plan.refusal.code, "archive-unsupported"] });
      refusals.push(plan.refusal);
      refusals.push({
        path: archive,
        code: "archive-unsupported",
        message: `"${archive}" needs an external unpacker and none is available; install 7-Zip (the product image includes it) or let the download client unpack the release`,
      });
      continue;
    }
    const listed = await tool.list(archive, limits);
    if (!listed.ok) {
      log.warn("release refused", { archive, codes: [listed.refusal.code], tool: tool.id });
      refusals.push(plan.refusal, listed.refusal);
      continue;
    }
    if (listed.listing.refusals.length > 0) {
      // Anything the listing refused refuses the set: extracting the good half
      // of a broken release is not an import, it is a guess.
      log.warn("release refused at listing", {
        archive,
        codes: [...new Set(listed.listing.refusals.map((refusal) => refusal.code))],
      });
      refusals.push(plan.refusal, ...listed.listing.refusals);
      continue;
    }
    log.debug("release opened", { archive, via: tool.id });
    const space = unpackSpaceRefusal(
      archive,
      sumBytes(
        listed.listing.entries.filter((entry) => !entry.directory).map((entry) => entry.sizeBytes),
      ),
      await freeBytesAt(root),
      margin,
    );
    if (space !== null) {
      refusals.push(space);
      continue;
    }
    const extraction = await tool.extract(listed.listing, staging);
    if (!extraction.ok) {
      log.warn("release refused after extraction", {
        archive,
        code: extraction.refusal.code,
      });
      refusals.push(plan.refusal, extraction.refusal);
      continue;
    }
    unpacked.push(...plannableFiles(extraction.files, staging));
  }

  const files: ImportCandidate[] = [];
  for (const file of unpacked) {
    const target = path.join(content, file.relativeName);
    await fs.mkdir(path.dirname(target), { recursive: true });
    try {
      // A link then an unlink: never a replace, so two archives that name the
      // same file are a refusal instead of one set silently overwriting another.
      await fs.link(file.sourcePath, target);
      await fs.unlink(file.sourcePath);
    } catch (error) {
      refusals.push({
        path: file.sourcePath,
        code: "archive-entry-unsafe",
        message: `"${file.relativeName}" is unpacked by more than one archive; only one copy would be placed`,
      });
      if ((error as { code?: unknown } | null)?.code !== "EEXIST") {
        refusals[refusals.length - 1] = {
          path: file.sourcePath,
          code: "archive-damaged",
          message: `the unpacked file "${file.relativeName}" could not be moved into place: ${messageOf(error)}`,
        };
      }
      continue;
    }
    files.push({ ...file, sourcePath: target });
  }

  log.info("release unpacked", {
    archives: packed.archives.length,
    files: files.length,
    refused: refusals.length,
    codes: [...new Set(refusals.map((refusal) => refusal.code))],
    elapsedMs: Date.now() - started,
  });

  return {
    // The extraction becomes this attempt's download root: a candidate's
    // `sourcePath` must be the reported `relativeName` under the root it was
    // reported against, and after unpacking that root is the folder we just
    // wrote. The library target still comes from the archive's own names.
    request: { ...request, files, downloadRoot: content },
    refusals,
    root,
  };
}
