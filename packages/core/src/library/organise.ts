/**
 * Organise: propose a template path, move only after a person has seen the plan,
 * and journal every move so it can be reversed.
 *
 * The safety shape is the import's, not a new one. A dry run writes nothing.
 * An apply re-checks the file it is about to move, writes `planned` before the
 * bytes move and finishes the row afterwards. A conflicting target is renamed
 * into `.held`, never overwritten, and the hold is journaled as its own move.
 * Undo walks the run backwards, so the last move is reversed first and a held
 * conflict is restored only after the file that displaced it has moved away.
 *
 * No step deletes a file. The move primitive is link-then-unlink, or a flushed
 * copy followed by unlink; a crash between the two stages leaves at least one
 * complete copy, and the next apply or undo reconciles a `planned` row.
 *
 * The implementation is split by responsibility under `./organise/`; this file
 * is the stable barrel.
 */

export * from "./organise/index.js";
