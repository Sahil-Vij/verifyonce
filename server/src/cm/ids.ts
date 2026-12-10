import { randomBytes } from "node:crypto";

/** Sortable by creation time, unguessable after that: prefix + base36 milliseconds + 16 hex chars. */
export function newId(prefix: "cr" | "c" | "fs", now: number): string {
  return `${prefix}_${now.toString(36).padStart(10, "0")}${randomBytes(8).toString("hex")}`;
}
