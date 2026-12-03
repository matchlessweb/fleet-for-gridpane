/**
 * The folder that holds a person's copy of Fleet on their own computer, and the
 * Setup page's commands made to run from any terminal by starting with a `cd` into
 * it. A new terminal opens in the home folder, where `npm run …` answers "Could not
 * read package.json" (seen 2026-12-02). The folder is typed once and kept in that
 * browser only: the app cannot know it, and it is never sent anywhere.
 *
 * No imports, so plain Node can load it (scripts/test-fleet-folder.ts does).
 */

/** The localStorage key. */
export const FLEET_FOLDER_KEY = "fleet_folder";

/**
 * What was typed, made into a folder to `cd` into, or null when it cannot be one.
 * Accepts a full path ("/Users/…") or one from the home folder ("~/…" or "~").
 * Surrounding quotes (as Finder's "Copy as Pathname" or a shell gives them) and a
 * trailing slash are dropped. A line break or a NUL is refused: either would split
 * or end the command it is put into.
 */
export function cleanFolder(typed: string): string | null {
  let f = typed.trim();
  if (f.length >= 2 && ((f.startsWith("'") && f.endsWith("'")) || (f.startsWith('"') && f.endsWith('"')))) f = f.slice(1, -1).trim();
  if (!f || /[\n\r\0]/.test(f)) return null;
  if (!(f.startsWith("/") || f === "~" || f.startsWith("~/"))) return null;
  while (f.length > 1 && f.endsWith("/") && f !== "~/") f = f.slice(0, -1);
  if (f === "~/") f = "~";
  return f;
}

/** One shell word, in single quotes: nothing inside is expanded. A ' becomes '\'' */
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The folder as the shell must see it. "~" stays outside the quotes, or it would not mean home. */
export function shellFolder(folder: string): string {
  if (folder === "~") return "~";
  if (folder.startsWith("~/")) return `~/${quote(folder.slice(2))}`;
  return quote(folder);
}

/**
 * The command, run in the folder. One line becomes `cd '<folder>' && <line>`, so it
 * stops if the folder is not there. Several lines get the `cd` as a line of its own
 * above them: each later line then runs in the folder. No folder (null): the command
 * as it was.
 */
export function inFolder(folder: string | null, command: string): string {
  if (!folder) return command;
  const cd = `cd ${shellFolder(folder)}`;
  return command.includes("\n") ? `${cd}\n${command}` : `${cd} && ${command}`;
}
