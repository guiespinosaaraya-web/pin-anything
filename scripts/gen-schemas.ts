/**
 * Writes the JSON Schemas in schemas/ from the zod contract in src/core/schema.ts.
 * Editors use pin.schema.json for autocompletion in pin.yaml; the tests fail if
 * these files drift from the code, so run `npm run schemas` after changing schema.ts.
 */
import { writeFileSync } from "node:fs";
import { renderSchemas } from "../src/core/json-schema.js";

for (const [file, content] of Object.entries(renderSchemas())) {
  writeFileSync(new URL(`../schemas/${file}`, import.meta.url), content);
  console.log(`wrote schemas/${file}`);
}
