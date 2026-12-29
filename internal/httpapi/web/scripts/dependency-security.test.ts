import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repositoryDir = path.resolve(webDir, "..", "..", "..");
const mobileDir = path.join(repositoryDir, "mobile", "capacitor");

async function readJson(filePath: string): Promise<any> {
  return JSON.parse(await fs.readFile(filePath, "utf8"));
}

function lockedVersions(lock: any, packageName: string): string[] {
  const suffix = `/node_modules/${packageName}`;
  return Object.entries(lock.packages || {})
    .filter(([packagePath]) => packagePath === `node_modules/${packageName}` || packagePath.endsWith(suffix))
    .map(([, value]: [string, any]) => value.version)
    .sort();
}

function compareVersions(left: string, right: string): number {
  const parse = (value: string): number[] => {
    const match = value.match(/^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
    if (!match) throw new Error(`Expected a semantic version, received ${value}`);
    return match.slice(1).map(Number);
  };
  const leftParts = parse(left);
  const rightParts = parse(right);
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index] !== rightParts[index]) return leftParts[index] - rightParts[index];
  }
  return 0;
}

function inRange(version: string, minimum: string, maximumExclusive: string): boolean {
  return compareVersions(version, minimum) >= 0 && compareVersions(version, maximumExclusive) < 0;
}

function expectLockedVersionsMatch(lock: any, packageName: string, declaredVersion: string): void {
  const versions = lockedVersions(lock, packageName);
  expect(versions.length).toBeGreaterThan(0);
  expect([...new Set(versions)]).toEqual([declaredVersion]);
}

async function installedVersion(workspace: string, packageName: string): Promise<string> {
  const manifest = await readJson(path.join(workspace, "node_modules", ...packageName.split("/"), "package.json"));
  return manifest.version;
}

function isVulnerableCapacitor8(version: string): boolean {
  return inRange(version, "8.0.0", "8.4.3") || inRange(version, "8.5.0", "8.5.1");
}

const tarFileTypes = new Set(["File", "OldFile", "ContiguousFile"]);

async function archiveFileSha256(tar: any, archivePath: string, memberPath: string): Promise<string> {
  let hash = "";
  await tar.list({
    file: archivePath,
    onEntry: async (entry: { type: string; path: string; size: number; bodyUsed: boolean; bytes: () => Promise<Uint8Array> }) => {
      const normalized = entry.path.replaceAll("\\", "/");
      if (tarFileTypes.has(entry.type) && entry.size > 0 && !entry.bodyUsed) {
        const bytes = await entry.bytes();
        if (normalized === memberPath) {
          hash = createHash("sha256").update(bytes).digest("hex");
        }
      }
    },
  });
  if (!hash) {
    throw new Error(`archive member ${memberPath} was not listed from ${archivePath}`);
  }
  return hash;
}

async function assertExtractedWithin(root: string): Promise<void> {
  async function walk(dir: string): Promise<void> {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      const relative = path.relative(root, fullPath);
      expect(relative.startsWith("..") || path.isAbsolute(relative)).toBe(false);
      if (entry.isDirectory()) await walk(fullPath);
    }
  }
  await walk(root);
}

async function assertExtractTemplate(
  tar: any,
  extractTemplate: (src: string, dir: string) => Promise<void>,
  archivePath: string,
  dest: string,
  marker: string,
): Promise<void> {
  const listedHash = await archiveFileSha256(tar, archivePath, marker);
  await extractTemplate(archivePath, dest);
  await assertExtractedWithin(dest);
  const extracted = await fs.readFile(path.join(dest, ...marker.split("/")));
  expect(createHash("sha256").update(extracted).digest("hex")).toBe(listedHash);
}

describe("security dependency resolutions", () => {
  it("keeps web dependency declarations, installed packages, and lock entries aligned and patched", async () => {
    const manifest = await readJson(path.join(webDir, "package.json"));
    const lock = await readJson(path.join(webDir, "package-lock.json"));

    expectLockedVersionsMatch(lock, "mermaid", manifest.dependencies.mermaid);
    expectLockedVersionsMatch(lock, "dompurify", manifest.dependencies.dompurify);
    expectLockedVersionsMatch(lock, "katex", manifest.overrides.katex);
    expectLockedVersionsMatch(lock, "source-map-js", manifest.overrides["source-map-js"]);
    expectLockedVersionsMatch(lock, "undici", manifest.overrides.undici);
    expectLockedVersionsMatch(lock, "ws", manifest.overrides.ws);
    expect(await installedVersion(webDir, "mermaid")).toBe(manifest.dependencies.mermaid);
    expect(await installedVersion(webDir, "dompurify")).toBe(manifest.dependencies.dompurify);
    expect(await installedVersion(webDir, "source-map-js")).toBe(manifest.overrides["source-map-js"]);
    expect(await installedVersion(webDir, "undici")).toBe(manifest.overrides.undici);
    expect(await installedVersion(webDir, "ws")).toBe(manifest.overrides.ws);
    expect(await installedVersion(webDir, "happy-dom")).toMatch(/^21\./);
    expect(compareVersions(await installedVersion(webDir, "happy-dom"), "21.0.4")).toBeGreaterThanOrEqual(0);

    for (const version of lockedVersions(lock, "katex")) {
      expect(inRange(version, "0.11.0", "0.18.2")).toBe(false);
    }
    for (const version of lockedVersions(lock, "source-map-js")) {
      expect(inRange(version, "1.0.0", "1.2.2")).toBe(false);
    }
    for (const version of lockedVersions(lock, "undici")) {
      expect(inRange(version, "7.0.0", "7.30.1")).toBe(false);
      expect(inRange(version, "6.5.0", "6.29.1")).toBe(false);
      expect(inRange(version, "8.0.0", "8.12.2")).toBe(false);
    }
    for (const version of lockedVersions(lock, "happy-dom")) {
      expect(inRange(version, "17.0.0", "21.0.4")).toBe(false);
      expect(compareVersions(version, "21.0.4")).toBeGreaterThanOrEqual(0);
    }
    for (const version of lockedVersions(lock, "dompurify")) {
      expect(inRange(version, "0.0.0", "3.5.0")).toBe(false);
    }
    for (const version of lockedVersions(lock, "ws")) {
      expect(inRange(version, "8.0.0", "8.23.0")).toBe(false);
    }
    expect(manifest.devDependencies["happy-dom"]).toMatch(/^\^21\./);
    expect(compareVersions(manifest.overrides.undici, "7.30.1")).toBeGreaterThanOrEqual(0);
    expect(compareVersions(manifest.overrides.ws, "8.23.1")).toBeGreaterThanOrEqual(0);
    expect(compareVersions(manifest.dependencies.dompurify, "3.5.1")).toBeGreaterThanOrEqual(0);
  });

  it("records the declared and installed dependencies incorporated into the generated Mermaid bundle", async () => {
    const manifest = await readJson(path.join(webDir, "package.json"));
    const metadata = await readJson(path.join(webDir, "vendor", "mermaid.meta.json"));
    const bundle = await fs.readFile(path.join(webDir, "vendor", "mermaid.min.js"));
    const katexPackageRoot = path.dirname(path.dirname(path.join(webDir, metadata.dependencies.katex.entry)));
    const installedKatex = await readJson(path.join(katexPackageRoot, "package.json"));

    expect(metadata.dependencies.mermaid.version).toBe(manifest.dependencies.mermaid);
    expect(metadata.dependencies.mermaid.entry).toMatch(/node_modules\/mermaid\/dist\/mermaid\.core\.mjs$/);
    expect(metadata.dependencies.katex.version).toBe(manifest.overrides.katex);
    expect(metadata.dependencies.katex.entry).toMatch(/node_modules\/katex\/dist\/katex\.mjs$/);
    expect(installedKatex.version).toBe(manifest.overrides.katex);
    expect(metadata.builder.esbuild).toBe(manifest.devDependencies.esbuild);
    expect(metadata.builder.legalComments).toBe("eof");
    expect(metadata.sha256).toBe(createHash("sha256").update(bundle).digest("hex"));
  });

  it("keeps Capacitor declarations, installed packages, and lock entries aligned and outside affected ranges", async () => {
    const manifest = await readJson(path.join(mobileDir, "package.json"));
    const lock = await readJson(path.join(mobileDir, "package-lock.json"));
    const declarations: Record<string, string> = {
      "@capacitor/android": manifest.dependencies["@capacitor/android"],
      "@capacitor/core": manifest.dependencies["@capacitor/core"],
      "@capacitor/cli": manifest.devDependencies["@capacitor/cli"],
    };

    expect(declarations["@capacitor/core"]).toBe(declarations["@capacitor/android"]);
    expect(declarations["@capacitor/cli"]).toBe(declarations["@capacitor/android"]);
    for (const [packageName, declaredVersion] of Object.entries(declarations)) {
      expectLockedVersionsMatch(lock, packageName, declaredVersion);
      expect(await installedVersion(mobileDir, packageName)).toBe(declaredVersion);
      expect(isVulnerableCapacitor8(declaredVersion)).toBe(false);
    }

    expectLockedVersionsMatch(lock, "tar", manifest.overrides.tar);
    expectLockedVersionsMatch(lock, "cross-spawn", manifest.overrides["cross-spawn"]);
    expectLockedVersionsMatch(lock, "glob", manifest.overrides.glob);
    expectLockedVersionsMatch(lock, "minimatch", manifest.overrides.minimatch);
    expect(await installedVersion(mobileDir, "tar")).toBe(manifest.overrides.tar);
    expect(await installedVersion(mobileDir, "cross-spawn")).toBe(manifest.overrides["cross-spawn"]);
    expect(await installedVersion(mobileDir, "glob")).toBe(manifest.overrides.glob);
    expect(await installedVersion(mobileDir, "minimatch")).toBe(manifest.overrides.minimatch);
    expect(compareVersions(manifest.overrides.tar, "8.2.3")).toBeGreaterThanOrEqual(0);
    expect(compareVersions(manifest.overrides["cross-spawn"], "7.1.2")).toBeGreaterThanOrEqual(0);
    expect(compareVersions(manifest.overrides.glob, "14.0.7")).toBeGreaterThanOrEqual(0);
    expect(compareVersions(manifest.overrides.minimatch, "11.0.10")).toBeGreaterThanOrEqual(0);
  });

  it("keeps the Capacitor tar override outside the CLI declared range and extractTemplate-compatible", async () => {
    const requireFromCapacitor = createRequire(path.join(mobileDir, "package.json"));
    const cliManifest = await readJson(path.join(mobileDir, "node_modules", "@capacitor", "cli", "package.json"));
    const tarManifest = await readJson(path.join(mobileDir, "node_modules", "tar", "package.json"));
    const lock = await readJson(path.join(mobileDir, "package-lock.json"));
    const manifest = await readJson(path.join(mobileDir, "package.json"));
    const tar = requireFromCapacitor("tar");
    const { extractTemplate } = requireFromCapacitor("./node_modules/@capacitor/cli/dist/util/template.js");
    const cliRoot = path.dirname(requireFromCapacitor.resolve("@capacitor/cli/package.json"));

    expect(cliManifest.dependencies.tar).toBe("^7.5.3");
    expect(manifest.overrides.tar).toMatch(/^8\.\d+\.\d+$/);
    expect(tarManifest.version).toBe(manifest.overrides.tar);
    expect(tarManifest.engines.node).toBe(">=22");
    expectLockedVersionsMatch(lock, "tar", manifest.overrides.tar);
    expect(typeof tar.extract).toBe("function");
    expect(typeof extractTemplate).toBe("function");

    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "cap-tar-extract-"));
    try {
      await assertExtractTemplate(
        tar,
        extractTemplate,
        path.join(cliRoot, "assets", "android-template.tar.gz"),
        path.join(scratch, "android"),
        "app/src/main/AndroidManifest.xml",
      );
      await assertExtractTemplate(
        tar,
        extractTemplate,
        path.join(cliRoot, "assets", "ios-spm-template.tar.gz"),
        path.join(scratch, "ios"),
        "App/App.xcodeproj/project.pbxproj",
      );
    } finally {
      await fs.rm(scratch, { recursive: true, force: true });
    }
  });
});
