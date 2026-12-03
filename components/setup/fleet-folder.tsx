"use client";

import { useId } from "react";
import { cleanFolder, FLEET_FOLDER_KEY, inFolder } from "@/lib/fleet-folder";
import { useStoredState } from "@/lib/use-stored-state";
import { CodeBlock, Input, PanelHeader } from "@/components/ui";

const asText = (text: string) => text;
const toText = (value: string) => (value.trim() === "" ? null : value);

/**
 * What was typed in the field (this browser only), and the folder it gives, or null.
 * Every reader of the key in this tab follows the same value.
 */
export function useFleetFolder(): { typed: string; folder: string | null; setTyped: (t: string) => void } {
  const [typed, setTyped] = useStoredState(FLEET_FOLDER_KEY, "", asText, toText);
  return { typed, folder: cleanFolder(typed), setTyped };
}

/** The words under a command, for the two cases. */
export function folderNote(folder: string | null): string {
  return folder
    ? "It starts by going to your copy of Fleet, so it runs from any terminal."
    : "Run it in a terminal that is in your copy of Fleet (the folder with package.json), or say where that is at the top of this page.";
}

/** The field at the top of the Setup page. */
export function FleetFolderSection() {
  const { typed, folder, setTyped } = useFleetFolder();
  const id = useId();
  const refused = typed.trim() !== "" && folder === null;
  return (
    <section className="flex flex-col gap-3" data-fleet-folder>
      <PanelHeader title="Your copy of Fleet" meta="this browser only" />
      <div className="flex max-w-[65ch] flex-col gap-2">
        <label className="eyebrow text-faint" htmlFor={id}>
          Folder on this computer
        </label>
        <Input
          id={id}
          type="text"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          className="w-full font-mono text-[12.5px]"
          placeholder="/Users/you/Projects/fleet"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          aria-invalid={refused || undefined}
          aria-describedby={`${id}-note`}
        />
        <p id={`${id}-note`} className={refused ? "text-pretty text-[12px] text-warning" : "text-pretty text-[12px] leading-relaxed text-muted-foreground"}>
          {refused
            ? "Give the whole path, starting with / or ~/, on one line."
            : folder
              ? "The commands on this page now start by going there, so they run from any terminal. Kept in this browser only; Fleet never sends it anywhere."
              : "The folder that holds Fleet, the one with package.json. A new terminal starts in your home folder, where these commands cannot run. Say where Fleet is and every command below starts by going there. Kept in this browser only."}
        </p>
      </div>
    </section>
  );
}

/** A command the Setup page shows, run in the person's copy of Fleet once they have said where it is. */
export function FleetCommand({ label, code }: { label: string; code: string }) {
  const { folder } = useFleetFolder();
  return <CodeBlock kind="command" label={label} code={inFolder(folder, code)} footnote={folder ? undefined : folderNote(null)} />;
}
