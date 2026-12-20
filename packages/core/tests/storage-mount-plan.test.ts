import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";

import {
  mountAccessDiagnostics,
  mountPlan,
  mountPlanOffered,
  type MountEnvironment,
  type MountPlan,
  type MountPlanInput,
  type MountStyle,
} from "../src/storage/mount-plan.js";

test("the copied command and script forward the same quoted path, timeout, and backing filesystem evidence", (t) => {
  const result = mountAccessDiagnostics("/media/O'Brien (Movies)", 27234, "freebootarr-fixture");
  const bin = mkdtempSync(join(tmpdir(), "freebootarr-storage-check-"));
  t.after(() => rmSync(bin, { recursive: true }));
  const containerId = "a".repeat(64);
  const cgroup = join(bin, "cgroup");
  writeFileSync(cgroup, `0::/system.slice/docker-${containerId}.scope\n`);
  writeFileSync(join(bin, "docker"), [
    "#!/bin/sh",
    "set -e",
    'case "$1" in',
    `  inspect) test "$7" = freebootarr-fixture; printf '${containerId}\\t1234\\tbind\\tfalse\\t/mnt/NAS Movies\\n' ;;`,
    `  exec) test "$3" = '${containerId}'; test "$4" = node; test "$9" = "/media/O'Brien (Movies)"; shift 3; exec "$@" ;;`,
    "  *) exit 2 ;;",
    "esac",
    "",
  ].join("\n"), { mode: 0o700 });
  writeFileSync(join(bin, "findmnt"),
    `#!/bin/sh\ntest "$5" = "/mnt/NAS Movies" && printf '0:45 rw,nosuid rw\\n'\n`, { mode: 0o700 });
  const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` };
  const module = [
    "export const runStorageAccessDiagnostic = async (args) => ({ output: JSON.stringify(args), passed: false });",
  ].join("\n");
  const probe = `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`;
  const run = (text: string) => spawnSync("sh", ["-s"], {
    input: text.replaceAll("/app/packages/core/dist/index.js", probe).replaceAll("/proc/$pid/cgroup", cgroup),
    encoding: "utf8", env,
  });

  const copied = run(result.command);
  const downloaded = run(result.script.content);
  assert.equal(copied.stderr, "");
  assert.equal(copied.status, 1, "the failed container access check is returned");
  const args: string[] = JSON.parse(copied.stdout);
  assert.deepEqual(args.slice(0, 5), ["/media/O'Brien (Movies)", "27234", "bind", "ro", "/mnt/NAS Movies"]);
  assert.match(args[5] ?? "", /^[\da-f-]{36}$/u);
  assert.deepEqual(args.slice(6), ["0:45", "rw,nosuid,rw", "1"]);
  assert.equal(downloaded.status, copied.status);
  assert.equal(downloaded.stdout, copied.stdout);

  writeFileSync(cgroup, `0::/system.slice/docker-${containerId}.scope-unrelated\n`);
  const reusedPid = run(result.command);
  assert.equal(reusedPid.status, copied.status);
  assert.deepEqual(JSON.parse(reusedPid.stdout), [...args.slice(0, -1), "0"]);
});

test("without a detected container, host diagnostics ask for its name instead of assuming a Compose project", () => {
  const result = mountAccessDiagnostics("/movies", 27234);
  for (const input of [result.command, result.script.content]) {
    const missing = spawnSync("sh", ["-s"], { input, encoding: "utf8" });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Run docker ps/);
  }
});

/**
 * The fixture every case starts from: a measured, working SMB mount on plain
 * Linux. A test overrides only the field it is about, so a failure names one
 * decision rather than a hand-built object.
 */
function base(overrides: Partial<MountPlanInput> = {}): MountPlanInput {
  return {
    share: { protocol: "smb", name: "Filmer" },
    host: "192.168.77.71",
    environment: "linux",
    style: "host-mount",
    containerPath: "/media/movie",
    hostPath: "/mnt/nas/Filmer",
    auth: { kind: "account", username: "media", domain: "WORKGROUP" },
    ids: { uid: 1000, gid: 1000 },
    smb: { vers: "3.1.1", addressKind: "ip" },
    platform: { autofs: true, idleTimeout: "10min", mountTimeout: "30s" },
    compose: { service: "api", baseFile: "compose.yaml", volumeName: "freebootarr-movie" },
    lxc: { id: "101", unprivileged: true },
    ...overrides,
  };
}

function file(plan: MountPlan, name: string): { name: string; content: string } {
  const found = plan.files.find((entry) => entry.name === name);
  assert.ok(found, `${name} is in the bundle`);
  return found;
}

function fstabLine(plan: MountPlan): string {
  const line = file(plan, "fstab.example")
    .content.split("\n")
    .find((entry) => entry !== "" && !entry.startsWith("#"));
  assert.ok(line, "the fstab example has a mount line");
  return line;
}

function driverOpts(plan: MountPlan): { type: string; o: string; device: string } {
  const lines = file(plan, "compose.override.yaml").content.split("\n");
  const value = (key: string): string => {
    const line = lines.find((entry) => entry.trimStart().startsWith(`${key}:`));
    assert.ok(line, `driver_opts carries ${key}`);
    return line
      .trimStart()
      .slice(key.length + 1)
      .trim()
      .replace(/^"(.*)"$/, "$1");
  };
  return { type: value("type"), o: value("o"), device: value("device") };
}

function bindPaths(plan: MountPlan): string[] {
  const contents = file(plan, "compose.override.yaml").content;
  return [...contents.matchAll(/^\s+(?:source|target): "(.*)"$/gm)].map((match) => match[1] ?? "");
}

const ENVIRONMENTS: readonly MountEnvironment[] = [
  "linux",
  "proxmox-vm",
  "proxmox-lxc",
  "nas-host",
  "docker-desktop",
  "windows",
];

const STYLES: readonly MountStyle[] = ["compose-volume", "host-mount", "docker-run", "lxc-bind"];

interface MatrixRow {
  readonly label: string;
  readonly offered: readonly MountStyle[];
  /** The bundle's names, in writing order, for each offered style. */
  readonly files: Readonly<Partial<Record<MountStyle, readonly string[]>>>;
}

const MATRIX: Readonly<Record<MountEnvironment, MatrixRow>> = {
  linux: {
    label: "Plain Linux",
    offered: ["compose-volume", "host-mount", "docker-run"],
    files: {
      "compose-volume": ["compose.override.yaml", "README.md"],
      "host-mount": ["fstab.example", "compose.override.yaml", "check-mount.sh", "smb-credentials.example", "README.md"],
      "docker-run": ["docker-run.sh", "README.md"],
    },
  },
  "proxmox-vm": {
    label: "Proxmox VM",
    offered: ["compose-volume", "host-mount", "docker-run"],
    files: {
      "compose-volume": ["compose.override.yaml", "README.md"],
      "host-mount": ["fstab.example", "compose.override.yaml", "check-mount.sh", "smb-credentials.example", "README.md"],
      "docker-run": ["docker-run.sh", "README.md"],
    },
  },
  "proxmox-lxc": {
    label: "Proxmox LXC",
    offered: ["lxc-bind"],
    files: {
      "lxc-bind": [
        "fstab.example",
        "lxc-mount.sh",
        "compose.override.yaml",
        "check-mount.sh",
        "smb-credentials.example",
        "README.md",
      ],
    },
  },
  "nas-host": {
    label: "NAS as the Docker host",
    offered: ["host-mount"],
    // The NAS already mounted the share: no fstab, and no credentials file
    // beside a share its own UI owns.
    files: { "host-mount": ["compose.override.yaml", "check-mount.sh", "README.md"] },
  },
  "docker-desktop": {
    label: "Docker Desktop",
    offered: ["compose-volume"],
    files: { "compose-volume": ["compose.override.yaml", "check-mount.sh", "README.md"] },
  },
  windows: {
    label: "Windows",
    offered: ["compose-volume", "docker-run"],
    files: {
      "compose-volume": ["compose.override.yaml", "README.md"],
      "docker-run": ["docker-run.sh", "README.md"],
    },
  },
};

test("every offered environment/style pair writes its files, and every other pair refuses", () => {
  for (const environment of ENVIRONMENTS) {
    const row = MATRIX[environment];
    assert.deepEqual(mountPlanOffered(environment), row.offered, `${environment}'s offered styles`);

    for (const style of STYLES) {
      const input = base({ environment, style });
      const plan = mountPlan(style === "compose-volume" || style === "docker-run"
        ? { ...input, auth: { kind: "guest" } }
        : input);
      const expected = row.files[style];
      if (expected === undefined) {
        assert.deepEqual(plan.files, [], `${environment}/${style} writes no file`);
        assert.deepEqual(plan.steps, []);
        assert.equal(plan.refusals.length, 1, `${environment}/${style} refuses once`);
        const refusal = plan.refusals[0];
        assert.ok(refusal);
        assert.equal(refusal.field, "style");
        assert.ok(
          refusal.reason.includes(row.label),
          `the refusal names ${row.label}: ${refusal.reason}`,
        );
        for (const offered of row.offered) {
          assert.ok(
            refusal.reason.includes(offered),
            `the refusal names the offered ${offered}: ${refusal.reason}`,
          );
        }
        continue;
      }

      assert.deepEqual(plan.refusals, [], `${environment}/${style} is offered`);
      assert.deepEqual(
        plan.files.map((entry) => entry.name),
        expected,
        `${environment}/${style}'s bundle`,
      );
      assert.ok(plan.steps.length > 0, `${environment}/${style} carries steps`);
      for (const entry of plan.files) {
        assert.ok(entry.content.length > 0, `${entry.name} has content`);
        assert.ok(entry.content.endsWith("\n"), `${entry.name} ends with a newline`);
      }
    }
  }
});

test("linux + host-mount + SMB account uses a host-local credentials file, not Docker options", () => {
  const plan = mountPlan(base());
  assert.match(
    fstabLine(plan),
    /^\/\/192\.168\.77\.71\/Filmer \/mnt\/nas\/Filmer cifs credentials=\/etc\/freebootarr\/smb-[0-9a-f]{12},vers=3\.1\.1,uid=1000,gid=1000,.*x-systemd\.automount,/,
  );
  const credentials = /credentials=([^,]+)/.exec(fstabLine(plan))?.[1];
  assert.ok(credentials);
  assert.ok(plan.steps.some((step) => step.includes(`sudoedit ${credentials}`)));
  assert.notEqual(
    /credentials=([^,]+)/.exec(fstabLine(mountPlan(base({ hostPath: "/mnt/nas/Other" }))))?.[1],
    credentials, "a second host mount must not overwrite this mount's credentials",
  );
  assert.doesNotMatch(file(plan, "compose.override.yaml").content, /credentials|driver_opts/);
});

test("a plan without autofs writes no x-systemd option", () => {
  const { platform: _platform, ...withoutPlatform } = base();
  const plan = mountPlan(withoutPlatform);
  assert.match(fstabLine(plan), /,nofail 0 0$/);
  assert.doesNotMatch(fstabLine(plan), /x-systemd/);
  assert.ok(
    plan.warnings.some((warning) => warning.includes("x-systemd.automount is off")),
    "the README says what autofs off costs",
  );
});

test("Docker local volumes refuse account mounts but still support guest mounts", () => {
  for (const style of ["compose-volume", "docker-run"] as const) {
    const account = mountPlan(base({ style }));
    assert.equal(account.refusals[0]?.field, "auth");
    assert.match(account.refusals[0]?.suggestion ?? "", /Host mount/);
    assert.deepEqual(account.files, []);
  }

  const guest = mountPlan(base({ style: "compose-volume", auth: { kind: "guest" } }));
  assert.match(file(guest, "compose.override.yaml").content, /- "freebootarr-movie:\/media\/movie"/);
  assert.equal(
    driverOpts(guest).o,
    "addr=192.168.77.71,guest,username=guest,sec=none,vers=3.1.1," +
      "uid=1000,gid=1000,file_mode=0770,dir_mode=0770",
  );
  assert.ok(
    !guest.files.some((entry) => entry.name === "smb-credentials.example"),
    "a guest share ships no credentials file",
  );
});

test("the NFS volume names nfsvers and hard, and the export as the device", () => {
  const plan = mountPlan(
    base({
      style: "compose-volume",
      share: { protocol: "nfs", name: "/mnt/storage/Filmer" },
      auth: { kind: "nfs" },
      nfs: { vers: "4.2" },
    }),
  );
  assert.deepEqual(driverOpts(plan), {
    type: "nfs",
    o: "addr=192.168.77.71,nfsvers=4.2,hard",
    device: "192.168.77.71:/mnt/storage/Filmer",
  });
  assert.ok(
    !plan.files.some((entry) => entry.name === "smb-credentials.example"),
    "NFS has no credential file",
  );
});

test("NFS on a host mount keeps nfsvers and hard, and grants no uid", () => {
  const plan = mountPlan(
    base({
      share: { protocol: "nfs", name: "/mnt/storage/Filmer" },
      auth: { kind: "nfs" },
      nfs: { vers: "4.2" },
    }),
  );
  assert.equal(
    fstabLine(plan),
    "192.168.77.71:/mnt/storage/Filmer /mnt/nas/Filmer nfs " +
      "nfsvers=4.2,hard,_netdev,nofail,x-systemd.automount," +
      "x-systemd.idle-timeout=10min,x-systemd.mount-timeout=30s 0 0",
  );
});

test("an unprivileged LXC maps the container's 1000 to the host's 101000, and says why", () => {
  const plan = mountPlan(
    base({ environment: "proxmox-lxc", style: "lxc-bind", lxc: { id: "101", unprivileged: true } }),
  );
  assert.match(fstabLine(plan), /uid=101000,gid=101000/);
  assert.match(file(plan, "fstab.example").content, /Unprivileged CT: container uid 1000 maps to host uid 101000/);
  assert.equal(
    file(plan, "lxc-mount.sh").content.split("\n").find((line) => line.startsWith("pct set")),
    "pct set 101 -mp0 '/mnt/nas/Filmer,mp=/media/movie'",
  );
  assert.match(file(plan, "lxc-mount.sh").content, /uid 101000/);
  assert.deepEqual(bindPaths(plan), ["/media/movie", "/media/movie"], "Docker runs inside the CT, not on the Proxmox host");
});

test("a privileged LXC has no idmap offset", () => {
  const plan = mountPlan(
    base({ environment: "proxmox-lxc", style: "lxc-bind", lxc: { id: "102", unprivileged: false } }),
  );
  assert.match(fstabLine(plan), /uid=1000,gid=1000/);
  assert.match(file(plan, "lxc-mount.sh").content, /This container is privileged/);
});

test("a NAS as the Docker host binds the folder it already mounted and writes no fstab", () => {
  const plan = mountPlan(
    base({
      environment: "nas-host",
      style: "host-mount",
      hostPath: "/volumeN/video",
      share: { protocol: "smb", name: "video" },
      auth: { kind: "guest" },
    }),
  );
  assert.deepEqual(
    plan.files.map((entry) => entry.name),
    ["compose.override.yaml", "check-mount.sh", "README.md"],
  );
  assert.deepEqual(bindPaths(plan), ["/volumeN/video", "/media/movie"]);
  assert.ok(
    !plan.files.some((entry) => entry.name === "fstab.example"),
    "there is no fstab line for a NAS that already mounts the share",
  );
  assert.match(plan.steps[0] ?? "", /already mounted/);
});

test("Docker Desktop's first step is the File-sharing setting and its override is a bind", () => {
  const plan = mountPlan(
    base({ environment: "docker-desktop", style: "compose-volume", hostPath: "/Users/user/media" }),
  );
  assert.deepEqual(
    plan.files.map((entry) => entry.name),
    ["compose.override.yaml", "check-mount.sh", "README.md"],
  );
  assert.match(plan.steps[0] ?? "", /^Settings → Resources → File sharing:/);
  const check = file(plan, "check-mount.sh").content;
  assert.match(
    check,
    /docker compose -f "\$base_file" run --rm --no-deps -v "\$host_path:\/probe:ro"/,
    "the script proves the daemon can see the folder",
  );
  assert.match(check, /File sharing/);
  assert.ok(plan.steps.some((step) => step.includes("check-mount.sh")));
  assert.match(file(plan, "README.md").content, /check-mount\.sh/);
  execFileSync("sh", ["-n"], { input: check });
  assert.deepEqual(bindPaths(plan), ["/Users/user/media", "/media/movie"]);
  assert.ok(!plan.files.some((entry) => entry.name === "fstab.example"));
});

test("a host mount's check script covers fstab, the mount and the daemon's view", () => {
  const plan = mountPlan(base());
  const check = file(plan, "check-mount.sh").content;
  assert.match(check, /findmnt -M "\$host_path"/);
  assert.match(check, /findmnt --fstab -M "\$host_path"/);
  assert.match(check, /docker compose -f "\$base_file"/);
  assert.ok(plan.steps.some((step) => step.includes("check-mount.sh")));
});

test("Docker Desktop carries the desktop-trial and File-sharing warning", () => {
  const plan = mountPlan(
    base({ environment: "docker-desktop", style: "compose-volume", hostPath: "/Users/user/media" }),
  );
  assert.ok(
    plan.warnings.some(
      (warning) =>
        warning.includes("desktop trial") &&
        warning.includes("enable writes only for managed folders") &&
        warning.includes("File-sharing"),
    ),
  );
});

test("a detected Desktop runtime warns even when the caller named Linux", () => {
  const plan = mountPlan(base({ runtime: { container: true, dockerDesktop: true } }));
  assert.ok(plan.warnings.some((warning) => warning.includes("desktop trial")));
});

test("docker-run creates the named volume and names the -v line", () => {
  const plan = mountPlan(base({ style: "docker-run", auth: { kind: "guest" }, mode: "ro" }));
  const script = file(plan, "docker-run.sh").content;
  assert.match(
    script,
    /docker volume create --driver local \\\n {2}--opt type=cifs --opt device='\/\/192\.168\.77\.71\/Filmer' \\\n/,
  );
  assert.match(script, /-v 'freebootarr-movie:\/media\/movie:ro'/);
  execFileSync("sh", ["-n"], { input: script });
});

test("the README is the numbered steps, the warnings and the environment's name first", () => {
  const plan = mountPlan(base({ environment: "proxmox-vm", style: "host-mount" }));
  const readme = file(plan, "README.md").content;
  assert.match(readme, /^# Proxmox VM:/);
  assert.match(readme, /inside the VM that runs Docker, not on the Proxmox host/);
  for (const [index, step] of plan.steps.entries()) {
    assert.ok(readme.includes(`${index + 1}. ${step}`), `step ${index + 1} is rendered`);
  }
  assert.match(readme, /## Warnings/);
  for (const warning of plan.warnings) {
    assert.ok(readme.includes(`- ${warning}`), "every warning is rendered");
  }
});

test("a legacy base file gets docker-compose.override.yml, the name Compose loads for it", () => {
  const plan = mountPlan(
    base({ compose: { service: "api", baseFile: "docker-compose.yml", volumeName: "freebootarr-movie" } }),
  );
  assert.deepEqual(
    plan.files.map((entry) => entry.name),
    ["fstab.example", "docker-compose.override.yml", "check-mount.sh", "smb-credentials.example", "README.md"],
  );
  assert.match(file(plan, "README.md").content, /Save docker-compose\.override\.yml/);
});

// ----------------------------------------------------------------- refusals

function refusalOf(overrides: Partial<MountPlanInput>): { field: string; reason: string; suggestion?: string } {
  const plan = mountPlan(base(overrides));
  assert.deepEqual(plan.files, [], "a refused plan writes no file");
  assert.deepEqual(plan.steps, []);
  const [refusal] = plan.refusals;
  assert.ok(refusal);
  return refusal;
}

test("a container path that is not absolute, is /, or carries .. is refused with a suggestion", () => {
  const relative = refusalOf({ containerPath: "media/movie" });
  assert.equal(relative.field, "containerPath");
  assert.match(relative.reason, /not absolute/);
  assert.equal(relative.suggestion, "Use /media/movie.");

  const root = refusalOf({ containerPath: "/" });
  assert.equal(root.field, "containerPath");
  assert.match(root.reason, /container's root/);

  const dotdot = refusalOf({ containerPath: "/media/../data" });
  assert.equal(dotdot.field, "containerPath");
  assert.match(dotdot.reason, /\.\./);
});

test("a container path inside /data, or at or under a configured root, is refused", () => {
  const data = refusalOf({ containerPath: "/data/movies" });
  assert.equal(data.field, "containerPath");
  assert.match(data.reason, /at or under \/data/);

  assert.equal(refusalOf({ containerPath: "/data" }).field, "containerPath");

  // An empty forbidden list is a deliberate choice, not a default.
  const allowed = mountPlan(base({ containerPath: "/data/movies", forbiddenTargets: [] }));
  assert.deepEqual(allowed.refusals, []);

  const configured = refusalOf({ containerPath: "/media/movie", configuredRoots: ["/media/movie"] });
  assert.equal(configured.field, "containerPath");
  assert.match(configured.reason, /configured library or download root/);
  assert.equal(refusalOf({ containerPath: "/media", configuredRoots: ["/media/movie"] }).field, "containerPath");

  const under = refusalOf({ containerPath: "/media/movie/4k", configuredRoots: ["/media/movie"] });
  assert.match(under.reason, /\/media\/movie/);

  // A sibling with a shared prefix is not under the root.
  const sibling = mountPlan(base({ containerPath: "/media/movies", configuredRoots: ["/media/movie"] }));
  assert.deepEqual(sibling.refusals, []);
});

test("a uid or gid that is not an integer 0-65535 is refused", () => {
  assert.equal(refusalOf({ ids: { uid: 70_000, gid: 1000 } }).field, "ids.uid");
  assert.equal(refusalOf({ ids: { uid: 1.5, gid: 1000 } }).field, "ids.uid");
  assert.equal(refusalOf({ ids: { uid: 1000, gid: -1 } }).field, "ids.gid");
  assert.deepEqual(mountPlan(base({ ids: { uid: 0, gid: 65_535 } })).refusals, [], "the bounds hold");
});

test("a read-only share is mounted with a warning, not refused", () => {
  const plan = mountPlan(base({ readOnly: true }));
  assert.deepEqual(plan.refusals, []);
  assert.ok(
    plan.warnings.some(
      (warning) =>
        warning.includes("read-only") &&
        warning.includes("cannot import downloads into it") &&
        warning.includes("write metadata and artwork beside media"),
    ),
    "the plan says which writes will refuse",
  );
  assert.match(fstabLine(plan), /,ro,/);
  assert.match(file(plan, "compose.override.yaml").content, /read_only: true/);
  assert.equal(refusalOf({ readOnly: true, mode: "rw" }).field, "mode");
});

test("existing host folders only generate a bind, at the requested access mode", () => {
  const plan = mountPlan(base({ existing: true, mode: "rw", hostPath: "/mnt/share (already mounted)" }));
  assert.deepEqual(plan.refusals, []);
  assert.deepEqual(plan.files.map((entry) => entry.name), ["compose.override.yaml", "check-mount.sh", "README.md"]);
  assert.deepEqual(bindPaths(plan), ["/mnt/share (already mounted)", "/media/movie"]);
  assert.match(file(plan, "compose.override.yaml").content, /read_only: false[\s\S]+create_host_path: false/);
  assert.ok(plan.warnings.some((warning) => warning.includes("not verified")));
});

test("a protocol the auth cannot carry is refused", () => {
  const nfsWithAccount = refusalOf({
    share: { protocol: "nfs", name: "/mnt/storage/Filmer" },
    auth: { kind: "account", username: "media" },
  });
  assert.equal(nfsWithAccount.field, "auth");
  assert.match(nfsWithAccount.reason, /NFS, which has no credential/);

  const smbWithNfs = refusalOf({ auth: { kind: "nfs" } });
  assert.equal(smbWithNfs.field, "auth");
  assert.match(smbWithNfs.reason, /SMB and needs guest or account auth/);
});

test("an SMB share name with a comma is refused because device: cannot carry it", () => {
  const refusal = refusalOf({ share: { protocol: "smb", name: "Films, old" } });
  assert.equal(refusal.field, "share.name");
  assert.match(refusal.reason, /comma/);
});

test("lxc-bind needs a numeric container id", () => {
  const { lxc: _lxc, ...withoutLxc } = base({ environment: "proxmox-lxc", style: "lxc-bind" });
  const missing = mountPlan(withoutLxc);
  assert.equal(missing.refusals[0]?.field, "lxc");
  assert.match(missing.refusals[0]?.reason ?? "", /container's id/);

  assert.equal(
    refusalOf({ environment: "proxmox-lxc", style: "lxc-bind", lxc: { id: "abc", unprivileged: true } })
      .field,
    "lxc.id",
  );
  assert.equal(
    refusalOf({ environment: "proxmox-lxc", style: "lxc-bind", lxc: { id: "", unprivileged: true } }).field,
    "lxc.id",
  );
});

test("a NAS host without its own path is refused: the NAS already mounts the share", () => {
  const { hostPath: _hostPath, ...withoutHostPath } = base({
    environment: "nas-host",
    style: "host-mount",
  });
  const plan = mountPlan(withoutHostPath);
  const [refusal] = plan.refusals;
  assert.ok(refusal);
  assert.equal(refusal.field, "hostPath");
  assert.match(refusal.reason, /existing folder's full path/);
  assert.match(refusal.suggestion ?? "", /volumeN\/video/);
});

test("a plan that needs the compose block refuses without it", () => {
  const { compose: _compose, ...withoutCompose } = base({ style: "compose-volume" });
  const plan = mountPlan({ ...withoutCompose, auth: { kind: "guest" } });
  const [refusal] = plan.refusals;
  assert.ok(refusal);
  assert.equal(refusal.field, "compose");

  const empty = refusalOf({
    style: "compose-volume",
    auth: { kind: "guest" },
    compose: { service: "", baseFile: "compose.yaml", volumeName: "freebootarr-movie" },
  });
  assert.equal(empty.field, "compose.service");

  const unnamed = refusalOf({
    style: "compose-volume",
    auth: { kind: "guest" },
    compose: { service: "api", baseFile: "compose.yaml", volumeName: "" },
  });
  assert.equal(unnamed.field, "compose.volumeName");
  assert.match(unnamed.suggestion ?? "", /freebootarr-movie/);
});

test("an environment this build does not know refuses instead of throwing", () => {
  const plan = mountPlan(base({ environment: "hyper-v" as MountEnvironment }));
  assert.equal(plan.refusals[0]?.field, "environment");
  assert.match(plan.refusals[0]?.reason ?? "", /hyper-v/);
  assert.deepEqual(mountPlanOffered("hyper-v" as MountEnvironment), []);
});

// ------------------------------------------------------------ the invariants

test("the credentials template fills only the account details, with a password placeholder", () => {
  const example = file(mountPlan(base()), "smb-credentials.example");
  assert.equal(example.content, "username=media\npassword=REPLACE_ME\ndomain=WORKGROUP\n");
  assert.equal(refusalOf({ auth: { kind: "account", username: "line\nbreak" } }).field, "username");
});

test("the bundle never contains a Dockerfile or a .env, and every entry is a fixed root name", () => {
  for (const environment of ENVIRONMENTS) {
    for (const style of MATRIX[environment].offered) {
      const plan = mountPlan(base({ environment, style }));
      const names = plan.files.map((entry) => entry.name);
      assert.ok(!names.includes("Dockerfile"), "a Dockerfile cannot add a mount");
      assert.ok(!names.includes(".env"), "a .env would replace the operator's own");
      for (const name of names) {
        assert.match(name, /^[A-Za-z0-9._-]+$/, `${name} sits at the archive root`);
      }
    }
  }
});

test("the same request produces the same bytes, key order included", () => {
  assert.equal(JSON.stringify(mountPlan(base())), JSON.stringify(mountPlan(base())));
});
