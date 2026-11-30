// SPDX-License-Identifier: MIT
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, FIXTURE } from "./generate-model-schemas.mjs";
import { buildManifest } from "./generate-yaml-schemas.mjs";

/** The serde field names of `TeamDeclaration`, read from its Rust source. */
function declarationFields() {
  const source = readFileSync(join(ROOT, "src-tauri/src/team_registry.rs"), "utf8");
  const body = source.split("pub struct TeamDeclaration {")[1].split("\n}\n")[0];
  return [...body.matchAll(/^ {4}pub (\w+):/gm)].map((m) => m[1]).filter((n) => n !== "extra");
}

test("the yaml-schemas page carries team.yaml with the declaration's fields", () => {
  const { doc } = buildManifest();
  const team = doc.schemas.find((s) => s.slug === "team-yaml");
  assert.ok(team, "team-yaml is in the catalog");
  assert.equal(team.path, "<context repo>/<team>/config/team.yaml");
  assert.equal(team.sourceFile, "src-tauri/src/team_registry.rs");
  const names = team.fields.map((f) => f.name);
  const exported = JSON.parse(readFileSync(join(ROOT, FIXTURE), "utf8")).schemas["team-yaml"];
  // Once the Rust export carries the schema, its rows replace the stand-in ones.
  const expected = exported ? Object.keys(exported.properties) : declarationFields();
  for (const key of expected) assert.ok(names.includes(key), key);
  const required = team.fields
    .filter((f) => f.required && !f.name.includes("."))
    .map((f) => f.name)
    .sort();
  assert.deepEqual(required, exported ? [...exported.required].sort() : ["lead", "title"]);
  // The example is a valid declaration's shape: the two required keys at the top level.
  for (const key of ["title:", "lead:"])
    assert.ok(
      team.example.split("\n").some((line) => line.startsWith(key)),
      key,
    );
});
