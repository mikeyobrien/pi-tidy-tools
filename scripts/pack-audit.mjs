import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, posix } from "node:path";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const RUNTIME_SOURCE_RE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;

function scriptKindFor(filePath) {
  if (filePath.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (
    filePath.endsWith(".ts") ||
    filePath.endsWith(".mts") ||
    filePath.endsWith(".cts")
  )
    return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

export function collectRuntimeSpecifiers(filePath, source) {
  const tree = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(filePath)
  );
  const specifiers = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const onlyTypes =
        !clause?.name &&
        bindings &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length > 0 &&
        bindings.elements.every((element) => element.isTypeOnly);
      if (!onlyTypes && ts.isStringLiteral(node.moduleSpecifier)) {
        specifiers.push(node.moduleSpecifier.text);
      }
    } else if (
      ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    } else if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require" &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return specifiers;
}

function relativeCandidates(fromFile, specifier) {
  const base = posix.normalize(posix.join(posix.dirname(fromFile), specifier));
  const candidates = [base];
  if (base.endsWith(".js")) {
    candidates.push(`${base.slice(0, -3)}.ts`, `${base.slice(0, -3)}.tsx`);
  } else if (base.endsWith(".mjs")) {
    candidates.push(`${base.slice(0, -4)}.mts`);
  } else if (base.endsWith(".cjs")) {
    candidates.push(`${base.slice(0, -4)}.cts`);
  } else if (!posix.extname(base)) {
    candidates.push(
      `${base}.ts`,
      `${base}.js`,
      `${base}.mjs`,
      `${base}.cjs`,
      `${base}/index.ts`,
      `${base}/index.js`,
      `${base}/index.mjs`
    );
  }
  return candidates;
}

function packageNameFromSpecifier(specifier) {
  return specifier.startsWith("@")
    ? specifier.split("/").slice(0, 2).join("/")
    : specifier.split("/")[0];
}

export function auditTarballImports({
  packageName,
  manifest,
  packedFiles,
  readFile,
}) {
  const fileSet = new Set(packedFiles);
  const declared = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ]);
  const sources = packedFiles.filter(
    (filePath) =>
      RUNTIME_SOURCE_RE.test(filePath) && !filePath.startsWith("public/app/")
  );

  const parsed = new Map();
  const referencedTargets = new Set();

  for (const filePath of sources) {
    const specifiers = collectRuntimeSpecifiers(filePath, readFile(filePath));
    parsed.set(filePath, specifiers);
    for (const specifier of specifiers) {
      if (!specifier || !specifier.startsWith(".")) continue;
      const match = relativeCandidates(filePath, specifier).find((candidate) =>
        fileSet.has(candidate)
      );
      if (!match) {
        throw new Error(
          `${packageName}: ${filePath} imports "${specifier}", which is missing from the packed tarball — add it to package.json "files"`
        );
      }
      referencedTargets.add(match);
    }
  }

  for (const [filePath, specifiers] of parsed) {
    if (filePath.startsWith("vendor/") && !referencedTargets.has(filePath)) {
      continue;
    }
    for (const specifier of specifiers) {
      if (
        !specifier ||
        specifier.startsWith(".") ||
        specifier.startsWith("node:")
      )
        continue;
      const dep = packageNameFromSpecifier(specifier);
      if (dep === packageName) continue;
      if (!declared.has(dep)) {
        throw new Error(
          `${packageName}: ${filePath} imports "${dep}" at runtime, which is not declared in dependencies or peerDependencies`
        );
      }
    }
  }
}

function collectExportTargets(value, field, out) {
  if (typeof value === "string") {
    out.push({ field, target: value });
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectExportTargets(item, field, out);
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      collectExportTargets(nested, `${field}[${key}]`, out);
    }
  }
}

export function auditManifestEntrypoints({
  packageName,
  manifest,
  packedFiles,
}) {
  const fileSet = new Set(packedFiles);
  const targets = [];

  if (typeof manifest.main === "string") {
    targets.push({ field: "main", target: manifest.main });
  }
  if (typeof manifest.types === "string") {
    targets.push({ field: "types", target: manifest.types });
  }
  if (typeof manifest.bin === "string") {
    targets.push({ field: "bin", target: manifest.bin });
  } else if (manifest.bin && typeof manifest.bin === "object") {
    for (const [command, target] of Object.entries(manifest.bin)) {
      if (typeof target === "string") {
        targets.push({ field: `bin.${command}`, target });
      }
    }
  }
  if (Array.isArray(manifest.pi?.extensions)) {
    for (const ext of manifest.pi.extensions) {
      if (typeof ext === "string") {
        targets.push({ field: "pi.extensions", target: ext });
      }
    }
  }
  if (manifest.exports) {
    collectExportTargets(manifest.exports, "exports", targets);
  }

  for (const { field, target } of targets) {
    if (!target.startsWith("./") || target.includes("*")) continue;
    const normalized = posix.normalize(target);
    if (!fileSet.has(normalized)) {
      throw new Error(
        `${packageName}: manifest ${field} points to "${target}", which is missing from the packed tarball — add it to package.json "files"`
      );
    }
  }
}

export function auditBackendManifests({
  packageName,
  workspaceDir,
  packedFiles,
  readFile,
}) {
  const backendsDir = join(workspaceDir, "backends");
  if (!existsSync(backendsDir)) return;
  const fileSet = new Set(packedFiles);

  for (const entry of readdirSync(backendsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifestOnDisk = join(backendsDir, entry.name, "backend.json");
    if (!existsSync(manifestOnDisk)) continue;

    const manifestPath = posix.join("backends", entry.name, "backend.json");
    if (!fileSet.has(manifestPath)) {
      throw new Error(
        `${packageName}: backend manifest ${manifestPath} is missing from the packed tarball — add it to package.json "files"`
      );
    }

    const backend = JSON.parse(readFile(manifestPath));
    const requiredRelative = [backend.entrypoint?.path, backend.configSchema];
    for (const rel of requiredRelative) {
      if (typeof rel !== "string" || !rel) continue;
      const target = posix.normalize(posix.join("backends", entry.name, rel));
      if (!fileSet.has(target)) {
        throw new Error(
          `${packageName}: ${manifestPath} references "${rel}", which is missing from the packed tarball (${target}) — add it to package.json "files"`
        );
      }
    }
  }
}

export function auditBundledCore({
  packageName,
  canonicalCore,
  packedFiles,
  readFile,
}) {
  const corePath = "vendor/pi-tidy-core/index.ts";
  if (!packedFiles.includes(corePath)) {
    throw new Error(
      `${packageName}: omitted bundled tidy core (${corePath}) — run node scripts/bundle-core.mjs`
    );
  }
  if (readFile(corePath) !== canonicalCore) {
    throw new Error(
      `${packageName}: ${corePath} drifted from packages/pi-tidy-core/index.ts — run node scripts/bundle-core.mjs`
    );
  }
}

export function auditWorkspaceTarball({
  packageName,
  workspaceDir,
  manifest,
  packedFiles,
  readFile,
  canonicalCore = readFileSync(
    join(workspaceDir, "..", "pi-tidy-core", "index.ts"),
    "utf8"
  ),
}) {
  auditBundledCore({ packageName, canonicalCore, packedFiles, readFile });
  auditManifestEntrypoints({ packageName, manifest, packedFiles });
  auditTarballImports({ packageName, manifest, packedFiles, readFile });
  auditBackendManifests({ packageName, workspaceDir, packedFiles, readFile });
}
