/**
 * Fail on a changeset that mixes private and published packages, or names an
 * unknown one. With `--drop-private`, then delete the private-only ones: the
 * Release workflow does so in its checkout before choosing a mode.
 */

// A CI script runs in bare Node, before any Effect runtime exists.
// @effect-diagnostics-next-line nodeBuiltinImport:off
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off
import path from "node:path";
import * as Array from "effect/Array";
import * as Order from "effect/Order";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const root = path.resolve(import.meta.dirname, "..");

const loadWorkspacePackages = (): Map<string, boolean> => {
  const packages = new Map<string, boolean>();
  const packagesDir = path.join(root, "packages");
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifestPath = path.join(packagesDir, entry.name, "package.json");
    if (!existsSync(manifestPath)) throw new Error(`Missing package manifest: ${manifestPath}`);
    const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (!isRecord(manifest) || typeof manifest.name !== "string")
      throw new Error(`Invalid package manifest: ${manifestPath}`);
    packages.set(manifest.name, manifest.private === true);
  }
  return packages;
};

const changesetPackages = (content: string): string[] => {
  const lines = content.split("\n");
  if (lines[0]?.trim() !== "---") return [];
  const names: string[] = [];
  for (const line of lines.slice(1)) {
    if (line.trim() === "---") break;
    const match = /^"([^"]+)":\s*\S+\s*$/.exec(line);
    if (match?.[1] !== undefined) names.push(match[1]);
  }
  return names;
};

const workspacePackages = loadWorkspacePackages();

const changesetDir = path.join(root, ".changeset");
const files = Array.sort(
  readdirSync(changesetDir).filter((file) => file.endsWith(".md") && file !== "README.md"),
  Order.String,
);

const problems: string[] = [];
const privateOnly: string[] = [];
for (const file of files) {
  const names = changesetPackages(readFileSync(path.join(changesetDir, file), "utf8"));
  for (const name of names.filter((pkg) => !workspacePackages.has(pkg))) {
    problems.push(`${file}: names ${name}, which is not a package in this workspace`);
  }
  const privateNames = names.filter((pkg) => workspacePackages.get(pkg) === true);
  const publishedNames = names.filter((pkg) => workspacePackages.get(pkg) === false);
  if (privateNames.length > 0 && publishedNames.length > 0) {
    problems.push(
      `${file}: mixes private package(s) ${privateNames.join(", ")} with published package(s) ${publishedNames.join(", ")}; split it in two, one changeset per kind`,
    );
  }
  if (privateNames.length > 0 && privateNames.length === names.length) privateOnly.push(file);
}

if (problems.length > 0) {
  // @effect-diagnostics-next-line globalConsole:off
  for (const problem of problems) console.error(problem);
  process.exitCode = 1;
} else {
  // @effect-diagnostics-next-line globalConsole:off
  console.log(`Checked ${files.length} changeset(s): none mixes private and published packages.`);
  if (process.argv.includes("--drop-private")) {
    for (const file of privateOnly) {
      rmSync(path.join(changesetDir, file));
      // @effect-diagnostics-next-line globalConsole:off
      console.log(`Dropped ${file}: it names only private packages.`);
    }
  }
}
