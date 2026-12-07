import { readFileSync } from "node:fs";
import type { RoleId } from "./roles.ts";

export type Participant = {
  /** Public identifier, as it appears in consents and signed requests: "cm", "src:bank", "org:quicklend". */
  id: string;
  roleId: RoleId;
  /** Where its routes are mounted, e.g. "/sources/bank". */
  path: string;
  kind: "cm" | "source" | "org";
  name: string;
  /** Orgs only: the consent purposes it may ask for. */
  purposes?: string[];
  /** Orgs only: where the consent manager posts its notifications, under `path`. */
  webhookPath?: string;
};

export type Directory = {
  participants: readonly Participant[];
  byId: (id: string) => Participant | undefined;
  byRole: (roleId: RoleId) => Participant;
  /** Absolute URL of a participant's route, e.g. urlOf("src:bank", "/fetch"). */
  urlOf: (id: string, subpath: string) => string;
};

const DIRECTORY_FILE = new URL("../../directory.json", import.meta.url);

/**
 * Who the participants are and where to reach them. Stands in for Account Aggregator's Central
 * Registry: a static file, with every participant on the same base URL because they run in one process.
 */
export function loadDirectory(publicUrl: string, file: URL = DIRECTORY_FILE): Directory {
  const base = publicUrl.replace(/\/+$/, "");
  const { participants } = JSON.parse(readFileSync(file, "utf8")) as { participants: Participant[] };
  const byId = new Map(participants.map((p) => [p.id, p]));
  const byRole = new Map(participants.map((p) => [p.roleId, p]));
  return {
    participants,
    byId: (id) => byId.get(id),
    byRole: (roleId) => {
      const p = byRole.get(roleId);
      if (!p) throw new Error(`No participant for role ${roleId} in directory.json`);
      return p;
    },
    urlOf: (id, subpath) => {
      const p = byId.get(id);
      if (!p) throw new Error(`Unknown participant ${id}`);
      return `${base}${p.path}${subpath}`;
    },
  };
}
