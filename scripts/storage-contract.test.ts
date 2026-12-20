import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CONFIG } from "../packages/core/src/config/index.js";
import { formatStorageAccessDiagnostic, verifiedHostMode } from "../packages/core/src/storage/access-diagnostic.js";
import { mountAccessDiagnostics } from "../packages/core/src/storage/mount-plan.js";
import { readStorageHostResult } from "../packages/ui/lib/storage-report.js";

test("the guide imports a verified verdict for a local backing filesystem, including Docker in LXC", () => {
  const bootId = "1b49cfd7-c14b-47b6-ae43-d293ec523864";
  const otherBootId = "0472cbde-8b05-4d81-93d6-7ac4b2b411f6";
  const local = {
    bootId, path: "/movies",
    mountInfo: "43 41 0:57 / /movies ro,relatime - cifs //nas/media rw",
  };
  const result = { mode: "ro", access: { read: { status: "allowed" }, write: { status: "read-only" } } } as const;
  for (const [evidence, expectedMode, reason] of [
    [{ bootId, device: "0:57", flags: "rw,relatime,rw" }, "rw", "docker-read-only"],
    [{ bootId, device: "0:57", flags: "rw,relatime,ro" }, "ro", "host-read-only"],
    [{ bootId, device: "8:1", flags: "rw" }, "unknown", "unresolved"], // NAS unmounted on host
    [{ bootId: otherBootId, device: "0:57", flags: "rw" }, "unknown", "unresolved"],
    [{ bootId: otherBootId, device: "0:57", flags: "rw", localContainer: true }, "rw", "docker-read-only"],
    [{ bootId: otherBootId, device: "8:1", flags: "rw", localContainer: true }, "unknown", "unresolved"],
  ] as const) {
    const mode = verifiedHostMode(evidence, local);
    const { output, passed } = formatStorageAccessDiagnostic(local.path, result, {
      mode, source: "/mnt/nas/movies", kind: "bind", dockerMode: "ro",
    });
    assert.equal(passed, false);
    assert.equal(mode, expectedMode);
    assert.deepEqual(readStorageHostResult(output, { path: local.path, mode: result.mode }),
      { hostMode: expectedMode, bindMode: "ro", reason });
    assert.equal(output.includes("WRITE BLOCKED: Docker mounted this folder read-only."), reason === "docker-read-only");
  }
});

test("each generated environment setting changes only its own bind in Compose", () => {
  const file = fileURLToPath(new URL("../compose.yaml", import.meta.url));
  const libraries = ["/movies", "/music", "/tv"];
  for (const selected of [null, ...libraries]) {
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, DOCKER_CONFIG: process.env.DOCKER_CONFIG };
    if (selected !== null) {
      const { deployEnv } = mountAccessDiagnostics(selected, CONFIG.setup.folderTimeoutMs.default);
      assert.ok(deployEnv);
      const [key, value] = deployEnv.content.trim().split("=");
      assert.ok(key !== undefined && value !== undefined);
      env[key] = value;
    }
    const config: { services: { api: { volumes: { target: string; read_only?: boolean }[] } } } = JSON.parse(
      execFileSync("docker", ["compose", "--env-file", "/dev/null", "-f", file, "config", "--format", "json"], { env, encoding: "utf8" }),
    );
    for (const target of [...libraries, "/downloads"]) {
      const bind = config.services.api.volumes.find((mount) => mount.target === target);
      assert.ok(bind, `template still binds ${target}`);
      assert.equal(bind.read_only === true, target !== selected && target !== "/downloads", `${selected ?? "default"}: ${target}`);
    }
  }
});
