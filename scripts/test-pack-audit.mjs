import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  auditBackendManifests,
  auditBundledCore,
  auditManifestEntrypoints,
  auditTarballImports,
} from "./pack-audit.mjs";

const mapReader = (files) => (filePath) => {
  if (!(filePath in files)) throw new Error(`unexpected read: ${filePath}`);
  return files[filePath];
};

test("catches omitted relative runtime modules across static, re-export, and dynamic imports (d040333)", () => {
  const files = {
    "index.ts":
      'import { render } from "./block-render.js";\nexport { render };\n',
  };
  assert.throws(
    () =>
      auditTarballImports({
        packageName: "@mobrienv/pi-tidy-tools",
        manifest: {},
        packedFiles: Object.keys(files),
        readFile: mapReader(files),
      }),
    /index\.ts imports "\.\/block-render\.js".*package\.json "files"/
  );

  const dynamicFiles = {
    "cli.mjs": 'export const load = () => import("./helper.mjs");\n',
  };
  assert.throws(
    () =>
      auditTarballImports({
        packageName: "@mobrienv/pi-tidy-bots",
        manifest: {},
        packedFiles: Object.keys(dynamicFiles),
        readFile: mapReader(dynamicFiles),
      }),
    /cli\.mjs imports "\.\/helper\.mjs".*package\.json "files"/
  );

  const withModule = {
    ...files,
    "block-render.ts": "export const render = () => [];\n",
  };
  auditTarballImports({
    packageName: "@mobrienv/pi-tidy-tools",
    manifest: {},
    packedFiles: Object.keys(withModule),
    readFile: mapReader(withModule),
  });
});

test("catches undeclared bare runtime imports in any workspace package and ignores type-only imports (9eb3f22)", () => {
  const files = {
    "index.ts": [
      'import type { Unused } from "dev-only-types";',
      'import { type AlsoType } from "another-dev-pkg";',
      'import { Type } from "typebox";',
      "export const schema = Type.Object({});",
    ].join("\n"),
  };
  assert.throws(
    () =>
      auditTarballImports({
        packageName: "@mobrienv/pi-tidy-subagents",
        manifest: { dependencies: {}, peerDependencies: {} },
        packedFiles: Object.keys(files),
        readFile: mapReader(files),
      }),
    /index\.ts imports "typebox" at runtime, which is not declared/
  );

  auditTarballImports({
    packageName: "@mobrienv/pi-tidy-subagents",
    manifest: { dependencies: {}, peerDependencies: { typebox: "*" } },
    packedFiles: Object.keys(files),
    readFile: mapReader(files),
  });
});

test("checks bare imports of referenced vendor files while skipping unreferenced vendor copies", () => {
  const unreferenced = {
    "index.ts": "export const ok = true;\n",
    "vendor/pi-tidy-core/index.ts":
      'import { visibleWidth } from "@earendil-works/pi-tui";\nexport { visibleWidth };\n',
  };
  auditTarballImports({
    packageName: "@mobrienv/pi-tidy-bots",
    manifest: {},
    packedFiles: Object.keys(unreferenced),
    readFile: mapReader(unreferenced),
  });

  const referenced = {
    "index.ts":
      'import { visibleWidth } from "./vendor/pi-tidy-core/index.js";\nexport { visibleWidth };\n',
    "vendor/pi-tidy-core/index.ts":
      'import { visibleWidth } from "@earendil-works/pi-tui";\nexport { visibleWidth };\n',
  };
  assert.throws(
    () =>
      auditTarballImports({
        packageName: "@mobrienv/pi-tidy-footer",
        manifest: {},
        packedFiles: Object.keys(referenced),
        readFile: mapReader(referenced),
      }),
    /vendor\/pi-tidy-core\/index\.ts imports "@earendil-works\/pi-tui"/
  );
});

test("catches omitted backend manifests, entrypoints, and config schemas (d4145dc)", () => {
  const dir = mkdtempSync(join(tmpdir(), "pack-audit-backends-"));
  try {
    mkdirSync(join(dir, "backends", "hermes"), { recursive: true });
    const backendManifest = JSON.stringify({
      id: "tidy.hermes",
      entrypoint: { path: "backend.mjs", args: [] },
      configSchema: "config.schema.json",
    });
    writeFileSync(
      join(dir, "backends", "hermes", "backend.json"),
      backendManifest
    );

    assert.throws(
      () =>
        auditBackendManifests({
          packageName: "@mobrienv/pi-tidy-bots",
          workspaceDir: dir,
          packedFiles: [],
          readFile: mapReader({}),
        }),
      /backends\/hermes\/backend\.json is missing from the packed tarball/
    );

    assert.throws(
      () =>
        auditBackendManifests({
          packageName: "@mobrienv/pi-tidy-bots",
          workspaceDir: dir,
          packedFiles: ["backends/hermes/backend.json"],
          readFile: mapReader({
            "backends/hermes/backend.json": backendManifest,
          }),
        }),
      /references "backend\.mjs", which is missing from the packed tarball/
    );

    auditBackendManifests({
      packageName: "@mobrienv/pi-tidy-bots",
      workspaceDir: dir,
      packedFiles: [
        "backends/hermes/backend.json",
        "backends/hermes/backend.mjs",
        "backends/hermes/config.schema.json",
      ],
      readFile: mapReader({
        "backends/hermes/backend.json": backendManifest,
      }),
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("catches missing manifest entrypoints and drifted vendored core", () => {
  assert.throws(
    () =>
      auditManifestEntrypoints({
        packageName: "@mobrienv/pi-tidy-memory",
        manifest: {
          main: "./dist/index.js",
          exports: { ".": { import: "./dist/index.js" } },
          pi: { extensions: ["./index.ts"] },
        },
        packedFiles: ["index.ts"],
      }),
    /manifest main points to "\.\/dist\/index\.js", which is missing/
  );

  assert.throws(
    () =>
      auditBundledCore({
        packageName: "@mobrienv/pi-tidy-tools",
        canonicalCore: "export const v = 1;\n",
        packedFiles: ["vendor/pi-tidy-core/index.ts"],
        readFile: mapReader({
          "vendor/pi-tidy-core/index.ts": "export const v = 2;\n",
        }),
      }),
    /drifted from packages\/pi-tidy-core\/index\.ts.*bundle-core\.mjs/
  );
});
