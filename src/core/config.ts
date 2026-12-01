import { readFile } from "node:fs/promises";
import { parseDocument } from "yaml";
import type { ZodError } from "zod";
import { ExitCode, PinError } from "./errors.js";
import { Config } from "./schema.js";

/** Parse and validate the text of a pin.yaml. `source` is only used in messages. */
export function parseConfig(text: string, source = "pin.yaml"): Config {
  const doc = parseDocument(text, { prettyErrors: true });
  if (doc.errors.length > 0) {
    throw new PinError(`${source} is not valid YAML`, ExitCode.Usage, doc.errors.map((e) => e.message));
  }
  const result = Config.safeParse(doc.toJS() ?? {}, {
    error: (issue) => (issue.code === "invalid_type" && issue.input === undefined ? "is required" : undefined),
  });
  if (!result.success) {
    throw new PinError(`${source} does not match the pin.yaml format`, ExitCode.Usage, formatIssues(result.error));
  }
  return result.data;
}

export async function loadConfig(file: string): Promise<Config> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new PinError(`no ${file} found. Run \`pin init\` first.`, ExitCode.Usage);
    }
    throw err;
  }
  return parseConfig(text, file);
}

export function formatIssues(error: ZodError): string[] {
  return error.issues.map((issue) => {
    const where = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    return `${where}: ${issue.message}`;
  });
}
