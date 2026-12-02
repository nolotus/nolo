import { Buffer } from "node:buffer";

/** LevelDB / SQLite BINARY key order. Accept pre-encoded keys in hot loops. */
export function compareUtf8Keys(a: string | Buffer, b: string | Buffer): number {
  return Buffer.compare(
    typeof a === "string" ? Buffer.from(a, "utf8") : a,
    typeof b === "string" ? Buffer.from(b, "utf8") : b,
  );
}
