import { readFileSync } from "node:fs";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import common from "../../../contracts/publish/common.schema.json" with { type: "json" };

export class DataError extends Error {
  override name = "DataError";
}

export const ajv = new Ajv2020({ strict: true, strictRequired: false, strictTypes: false, strictTuples: false });
ajv.addSchema(common);

export function read<T>(path: string, validate: ValidateFunction): T {
  let document: unknown;
  try {
    document = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new DataError(`${path}: nicht lesbar. ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!validate(document)) {
    const [first] = validate.errors ?? [];
    throw new DataError(`${path}: verletzt das Schema bei ${first?.instancePath || "/"}: ${first?.message} (${first?.schemaPath})`);
  }
  return document as T;
}

export function demand(condition: boolean, path: string, problem: string): asserts condition {
  if (!condition) throw new DataError(`${path}: ${problem}`);
}
