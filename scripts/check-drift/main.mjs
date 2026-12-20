import { report } from "./context.mjs";
import repository from "./checks/repository.mjs";
import migrations from "./checks/migrations.mjs";
import docs from "./checks/docs.mjs";
import features from "./checks/features.mjs";
import cli from "./checks/cli.mjs";
import settings from "./checks/settings.mjs";
import duplicatesWire from "./checks/duplicates-wire.mjs";
import vocabulary from "./checks/vocabulary.mjs";
import ui from "./checks/ui.mjs";
import operations from "./checks/operations.mjs";
import release from "./checks/release.mjs";
import shape from "./checks/shape.mjs";

for (const check of [repository, migrations, docs, features, cli, settings, duplicatesWire, vocabulary, ui, operations, release, shape]) {
  check();
}

report();
