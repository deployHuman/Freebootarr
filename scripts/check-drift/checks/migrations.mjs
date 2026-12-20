import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import {
  ROOT, pass, warn, fail, run, git, tracked, untracked, allFiles,
  read, has, readTsTree, sourceFiles, features, featureChunks, settingsSource,
} from "../context.mjs";

export default function check() {
// ---------------------------------------------------------------------------
// C. Migrations.
// ---------------------------------------------------------------------------

const migrations = readdirSync(join(ROOT, "packages/core/migrations"))
  .filter((file) => file.endsWith(".sql"))
  .sort();
const migrationProblems = [];
migrations.forEach((file, index) => {
  const expected = String(index + 1).padStart(4, "0");
  if (!new RegExp(`^${expected}-.+\\.sql$`).test(file)) {
    migrationProblems.push(`${file} (expected ${expected}-*.sql)`);
  }
});
if (migrationProblems.length === 0) {
  pass("schema", `${migrations.length} migrations are contiguous from 0001`);
} else {
  fail("schema", `migration numbering: ${migrationProblems.join(", ")}`);
}

// A committed migration is frozen. The runner applies by `user_version`, so an
// install already past a file never runs it again: an edit reaches fresh
// databases only, and two installs of one version then hold different schemas.
// The first committed blob of each file is the reference, compared with HEAD's
// blob and with the file on disk. `--no-renames` makes a rename an add, so a
// renamed file is compared with its new name's first commit and the numbering
// check above owns the rename itself. A file never committed is still a draft.
//
// The pre-release chain was squashed into 0001-initial-schema.sql; until the
// publication history rewrite makes that file the first commit, it is compared
// with the recorded blob below. New migrations (0002+) still freeze against
// their own first commit. Re-squashing the baseline updates this blob with it.
const MIGRATIONS_DIR = "packages/core/migrations";
const BASELINE_MIGRATION = "0001-initial-schema.sql";
const BASELINE_BLOB = "23ff5c960cf512b8495e0db8a0ffcba534df84af";
const firstAdds = new Map();
let addCommit = null;
for (const line of git("log", "--no-renames", "--diff-filter=A", "--format=@%H", "--name-only", "--", MIGRATIONS_DIR).split("\n")) {
  if (line.startsWith("@")) addCommit = line.slice(1);
  else if (line.endsWith(".sql") && addCommit !== null) firstAdds.set(line, addCommit);
}
const committedMigrations = migrations
  .map((file) => `${MIGRATIONS_DIR}/${file}`)
  .filter((path) => firstAdds.has(path));
const headBlobs = new Map(
  git("ls-tree", "HEAD", `${MIGRATIONS_DIR}/`)
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [meta, path] = line.split("\t");
      return [path, meta.split(" ")[2]];
    }),
);
const originalBlobs = committedMigrations.length === 0
  ? []
  : git("rev-parse", ...committedMigrations.map((path) => `${firstAdds.get(path)}:${path}`)).split("\n");
const diskBlobs = committedMigrations.length === 0
  ? []
  : git("hash-object", "--", ...committedMigrations).split("\n");
const baselinePath = `${MIGRATIONS_DIR}/${BASELINE_MIGRATION}`;
let baselineMatches = false;
const rewrittenMigrations = committedMigrations.flatMap((path, index) => {
  const original = originalBlobs[index];
  const head = headBlobs.get(path);
  const disk = diskBlobs[index];
  if (path === baselinePath && disk === BASELINE_BLOB && (head === BASELINE_BLOB || head === original)) {
    baselineMatches = true;
    return [];
  }
  const where = [];
  if (head !== original) where.push("HEAD");
  if (disk !== original) where.push("working tree");
  return where.length === 0 ? [] : [`${path.slice(MIGRATIONS_DIR.length + 1)} (${where.join(" and ")} ${where.length === 1 ? "differs" : "differ"} from ${firstAdds.get(path).slice(0, 7)})`];
});
if (committedMigrations.length === 0) {
  warn("schema", "no committed migration was found in git history; immutability is unchecked");
} else if (rewrittenMigrations.length === 0) {
  if (baselineMatches && committedMigrations.length === 1) {
    pass("schema", `${BASELINE_MIGRATION} matches the recorded baseline blob`);
  } else if (baselineMatches) {
    pass(
      "schema",
      `${committedMigrations.length - 1} committed migrations are byte-identical to their first commit; ${BASELINE_MIGRATION} matches the recorded baseline blob`,
    );
  } else {
    pass("schema", `${committedMigrations.length} committed migrations are byte-identical to their first commit`);
  }
} else {
  fail(
    "schema",
    `a committed migration was rewritten: ${rewrittenMigrations.join(", ")} — revert it and put the change in a new numbered migration`,
  );
}


}
