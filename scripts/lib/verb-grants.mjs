// SPDX-License-Identifier: MIT
import { fnBody, matchBracket, parseItems, stringLiterals } from "./rust.mjs";

/** `Cow::Borrowed(x)` is `x` to the reader below: the borrow only types the function's return. */
function unwrapBorrowed(source) {
  const marker = "Cow::Borrowed(";
  let at = source.indexOf(marker);
  while (at >= 0) {
    const open = at + marker.length - 1;
    const end = matchBracket(source, open);
    source = source.slice(0, at) + source.slice(open + 1, end - 1).trim() + source.slice(end);
    at = source.indexOf(marker);
  }
  return source;
}

/** Read the conditional grant branches Rust executes before falling back to spec.grant. */
export function conditionalVerbGrants(app, verbs) {
  const source = unwrapBorrowed(
    fnBody(app.file("src-tauri/src/verbs/registry.rs"), "required_capability"),
  );
  const binding = fnBody(app.file("src-tauri/src/records/binding.rs"), "capability");
  const scopes = parseItems(app.file("src-tauri/src/records/schema.rs")).get("Scope").members;
  const privateVariant = binding.match(/scope\s*==\s*Scope::(\w+)/)?.[1];
  const boundGrants = new Map(
    [...binding.matchAll(/\(\s*(true|false)\s*,\s*(true|false)\s*\)\s*=>\s*"([^"]+)"/g)].map(
      (match) => [`${match[1]}:${match[2]}`, match[3]],
    ),
  );
  if (!privateVariant || boundGrants.size !== 4)
    throw new Error("Unsupported records capability policy");
  const grants = Object.fromEntries(verbs.map((verb) => [verb.name, []]));
  let offset = 0;
  while (offset < source.length) {
    const next = /\bif\s+/.exec(source.slice(offset));
    if (!next) break;
    const start = offset + next.index + next[0].length;
    const open = source.indexOf("{", start);
    const end = matchBracket(source, open);
    const condition = source.slice(start, open);
    const body = source.slice(open + 1, end - 1);
    // The host-only topics' branch grants nothing: no frame reaches them, so no page row.
    if (/^return\s+HOST_ONLY\s*;$/.test(body.trim())) {
      offset = end;
      continue;
    }
    // The `mcp.*` verbs' branch names the grant per server at call time (`mcp:call:<server>`), so
    // it has no fixed topic; those verbs keep their spec grant here.
    if (/\bMCP_CALL_PREFIX\b/.test(body)) {
      offset = end;
      continue;
    }
    const names = stringLiterals(
      condition.match(/matches!\((?:self\.name\.as_str\(\)|&\*self\.name),([\s\S]*?)\)/)?.[1] ?? "",
    );
    const prefix = condition.match(/self\.name\.starts_with\("([^"]+)"\)/)?.[1];
    const topic = condition.match(/args\["topic"\]\s*==\s*"([^"]+)"/)?.[1];
    if (!topic || !names.length) throw new Error("Unsupported conditional verb/topic policy");
    const writeClass = body
      .match(/binding::capability\(\s*scope,\s*self\.class\s*==\s*Class::(\w+)\s*,?\s*\)/)?.[1]
      ?.toLowerCase();
    const caller = body.match(
      /if\s+caller\.scope\s*==\s*"([^"]+)"\s*\{\s*"([^"]+)"\s*\}\s*else\s*\{\s*"([^"]+)"/,
    );
    const constant = body.trim().match(/^return\s+"([^"]+)"\s*;/)?.[1];
    for (const verb of verbs) {
      const matchesPrefix = prefix && verb.name.startsWith(prefix);
      if (!matchesPrefix && !names.includes(verb.name)) continue;
      if (writeClass) {
        for (const scope of scopes) {
          const capability = boundGrants.get(
            `${scope.rustName === privateVariant}:${verb.class === writeClass}`,
          );
          grants[verb.name].push({
            ...(matchesPrefix ? {} : { topic }),
            collectionScope: scope.name,
            capability,
          });
        }
      } else if (caller) {
        grants[verb.name].push(
          { topic, callerScope: caller[1], capability: caller[2] },
          { topic, callerScope: "other", capability: caller[3] },
        );
      } else if (constant) {
        grants[verb.name].push({ topic, capability: constant });
      } else throw new Error("Unsupported conditional capability branch");
    }
    offset = end;
  }
  return grants;
}

export function describeConditionalGrant(rule) {
  return (
    [
      rule.topic && `topic=${rule.topic}`,
      rule.callerScope && `caller scope=${rule.callerScope}`,
      rule.collectionScope && `bound collection scope=${rule.collectionScope}`,
    ]
      .filter(Boolean)
      .join("; ") + ` → ${rule.capability}`
  );
}
