import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

const linuxX64Natives = [
  "@img/sharp-linux-x64",
  "@img/sharp-libvips-linux-x64",
  "@resvg/resvg-js-linux-x64-gnu",
];

describe("linux-x64 native resolution", () => {
  it("keeps sharp and resvg linux-x64 packages under the current pnpm overrides", () => {
    const workspace = readFileSync(path.join(repoRoot, "pnpm-workspace.yaml"), "utf8");
    const lockfile = readFileSync(path.join(repoRoot, "pnpm-lock.yaml"), "utf8");

    expect(workspace).toContain('"esbuild>@esbuild/darwin-arm64": "-"');
    expect(workspace).toContain('"lightningcss>lightningcss-linux-x64-musl": "-"');

    for (const name of linuxX64Natives) {
      const negated = workspace.split("\n").some(
        (line) => line.includes(name) && line.includes('"-"'),
      );
      expect(negated).toBe(false);
      expect(lockfile).toContain(`'${name}':`);
      expect(lockfile).toContain(`${name}@`);
    }
  });
});
