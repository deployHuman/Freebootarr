import { test } from "node:test";
import assert from "node:assert/strict";

import {
  analysePlugin,
  CORE_API,
  parseManifest,
  type PluginAnalysis,
  type PluginManifest,
} from "../src/plugins/index.js";

function manifest(overrides: Record<string, unknown> = {}): PluginManifest {
  return parseManifest({
    id: "org.example.scorer",
    name: "Example scorer",
    version: "1.0.0",
    coreApi: CORE_API,
    entry: "main.js",
    kinds: ["scorer"],
    mediaTypes: ["movie"],
    components: ["example_component"],
    ...overrides,
  });
}

function analyse(source: string, overrides: Record<string, unknown> = {}): PluginAnalysis {
  return analysePlugin(manifest(overrides), source);
}

function ids(analysis: PluginAnalysis): string[] {
  return analysis.findings.map((finding) => finding.id);
}

function blockingIds(analysis: PluginAnalysis): string[] {
  return analysis.findings
    .filter((finding) => finding.severity === "blocking")
    .map((finding) => finding.id);
}

test("database access is blocking", () => {
  const analysis = analyse('const { DatabaseSync } = require("node:sqlite");\n');

  assert.equal(analysis.blocking, true);
  assert.equal(analysis.risk, "high");
  assert.ok(blockingIds(analysis).includes("database-access"));
  assert.match(analysis.findings.find((entry) => entry.id === "database-access")?.evidence ?? "", /line 1/);
});

test("dynamic code evaluation is blocking", () => {
  assert.ok(blockingIds(analyse('eval("2 + 2");\n')).includes("dynamic-code"));
  assert.ok(blockingIds(analyse('const f = new Function("return 1");\n')).includes("dynamic-code"));
});

test("process spawning is blocking", () => {
  const analysis = analyse('import { spawn } from "node:child_process";\nspawn("ls", []);\n');

  assert.equal(analysis.blocking, true);
  assert.ok(blockingIds(analysis).includes("process-spawn"));
});

test("network use without a network grant is blocking", () => {
  const analysis = analyse('await fetch("https://api.example.com/v1/search");\n');

  assert.equal(analysis.blocking, true);
  assert.ok(blockingIds(analysis).includes("network-ungranted"));
});

test("filesystem writes without a writePaths grant are blocking", () => {
  const analysis = analyse(
    'import fs from "node:fs";\nfs.writeFileSync("/library/file.txt", "x");\n',
  );

  assert.equal(analysis.blocking, true);
  assert.ok(blockingIds(analysis).includes("fs-write-ungranted"));
});

test("a declared network grant suppresses the network finding", () => {
  const analysis = analyse('await fetch("https://api.example.com/v1/search");\n', {
    capabilities: { network: ["api.example.com"] },
  });

  assert.equal(ids(analysis).includes("network-ungranted"), false);
  assert.equal(ids(analysis).includes("network-host-ungranted"), false);
  assert.equal(analysis.blocking, false);
  assert.ok(analysis.summary.includes("Reaches api.example.com."));
});

test("a granted host in source is not blocking, an ungranted host is", () => {
  const granted = analyse('await fetch("https://api.example.com/v1");\n', {
    capabilities: { network: ["api.example.com"] },
  });
  assert.equal(granted.blocking, false);

  const wildcard = analyse('await fetch("https://sub.example.com/v1");\n', {
    capabilities: { network: ["*.example.com"] },
  });
  assert.equal(wildcard.blocking, false);

  const apex = analyse('await fetch("https://example.com/v1");\n', {
    capabilities: { network: ["*.example.com"] },
  });
  assert.ok(blockingIds(apex).includes("network-host-ungranted"));

  const ungranted = analyse('await fetch("https://evil.example.net/v1");\n', {
    capabilities: { network: ["*.example.com"] },
  });
  assert.equal(ungranted.blocking, true);
  assert.ok(blockingIds(ungranted).includes("network-host-ungranted"));
});

test("an options-style host is extracted and checked against the grant", () => {
  const ungranted = analyse('http.request({ host: "internal-box", path: "/" });\n', {
    capabilities: { network: ["api.example.com"] },
  });
  assert.ok(blockingIds(ungranted).includes("network-host-ungranted"));

  const granted = analyse('http.request({ host: "internal-box", path: "/" });\n', {
    capabilities: { network: ["internal-box"] },
  });
  assert.equal(granted.blocking, false);
});

test("a granted port is required when the grant names one", () => {
  const allowed = analyse('await fetch("https://api.example.com:8443/v1");\n', {
    capabilities: { network: ["api.example.com:8443"] },
  });
  assert.equal(allowed.blocking, false);

  const wrongPort = analyse('await fetch("https://api.example.com/v1");\n', {
    capabilities: { network: ["api.example.com:8443"] },
  });
  assert.ok(blockingIds(wrongPort).includes("network-host-ungranted"));
});

test("declared but unused grants, env access and large entries are warnings", () => {
  const unused = analyse("export const value = 1;\n", {
    capabilities: { network: ["api.example.com"], secrets: ["qbit_password"], writePaths: ["/mnt/library"] },
  });
  assert.equal(unused.blocking, false);
  assert.equal(unused.risk, "medium");
  assert.ok(ids(unused).includes("network-grant-unused"));
  assert.ok(ids(unused).includes("fs-write-grant-unused"));
  assert.ok(ids(unused).includes("secrets-grant-unused"));
  assert.ok(unused.summary.includes("Writes to /mnt/library."));
  assert.ok(unused.summary.includes("Reads the secret qbit_password by name."));

  const env = analyse("const name = process.env.QBIT_USER;\n");
  assert.ok(ids(env).includes("env-access"));
  assert.equal(env.risk, "medium");

  const large = analyse(`// ${"x".repeat(70 * 1024)}\n`);
  assert.ok(ids(large).includes("large-entry"));
});

test("an undeclared secret name in source is a warning", () => {
  const analysis = analyse('const value = secrets.get("qbit_password");\n');

  assert.ok(ids(analysis).includes("secret-undeclared"));
  assert.equal(analysis.blocking, false);
});

test("a secret literal is warned about and its value is redacted from evidence", () => {
  const analysis = analyse('const password = "hunter2";\n');
  const finding = analysis.findings.find((entry) => entry.id === "secret-literal");

  assert.ok(finding);
  assert.equal(finding?.evidence?.includes("hunter2"), false);
  assert.match(finding?.evidence ?? "", /\*\*\*/);
});

test("the summary renders the manifest's grants as sentences", () => {
  const analysis = analyse("export const value = 1;\n", {
    kinds: ["scorer", "validator"],
    mediaTypes: ["movie", "music"],
    components: ["preferred_edition"],
    capabilities: {
      network: ["api.example.com:8443"],
      readPaths: ["/mnt/library"],
      writePaths: ["/mnt/library"],
      secrets: ["qbit_password"],
      events: ["decision.recorded"],
    },
  });

  assert.ok(analysis.summary.includes("Declares the scorer, validator kind."));
  assert.ok(analysis.summary.includes("Applies to movie, music."));
  assert.ok(analysis.summary.includes("Owns the preferred_edition component."));
  assert.ok(analysis.summary.includes("Reaches api.example.com:8443."));
  assert.ok(analysis.summary.includes("Reads /mnt/library."));
  assert.ok(analysis.summary.includes("Writes to /mnt/library."));
  assert.ok(analysis.summary.includes("Subscribes to decision.recorded."));
});

test("a different core API is a blocking finding", () => {
  const analysis = analyse("export const value = 1;\n", { coreApi: 99 });

  assert.equal(analysis.blocking, true);
  assert.ok(blockingIds(analysis).includes("core-api-mismatch"));
});

test("clean source with no grants is low risk", () => {
  const analysis = analyse("export function rate(input) { return input; }\n");

  assert.equal(analysis.blocking, false);
  assert.equal(analysis.risk, "low");
  assert.deepEqual(analysis.findings, []);
});
