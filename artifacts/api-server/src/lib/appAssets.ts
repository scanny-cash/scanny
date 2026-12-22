import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Bundles run in dist/; source modules run one directory deeper in src/.
// Neither path depends on the process's launch directory.
const bundledAssets = fileURLToPath(new URL("../assets/", import.meta.url));
export const appAssetsDirectory = existsSync(bundledAssets)
  ? bundledAssets
  : fileURLToPath(new URL("../../assets/", import.meta.url));
