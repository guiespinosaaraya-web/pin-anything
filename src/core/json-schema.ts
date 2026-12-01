import { z } from "zod";
import { AcceptEntry, CaseSnapshot, Config, Surface } from "./schema.js";

const BASE = "https://raw.githubusercontent.com/guiespinosaaraya-web/pin-anything/main/schemas";

const entries = {
  "pin.schema.json": { schema: Config, title: "pin.yaml" },
  "surface.schema.json": { schema: Surface, title: "pin-anything surface" },
  "case.schema.json": { schema: CaseSnapshot, title: "pin-anything stored case" },
  "history-entry.schema.json": { schema: AcceptEntry, title: "pin-anything accept history entry" },
} as const;

/** File name -> pretty-printed JSON Schema, deterministic so it can be committed. */
export function renderSchemas(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [file, { schema, title }] of Object.entries(entries)) {
    const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
    const { $schema, ...rest } = json;
    const withId = { $schema, $id: `${BASE}/${file}`, title, ...rest };
    out[file] = `${JSON.stringify(withId, null, 2)}\n`;
  }
  return out;
}
