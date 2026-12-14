import { fileURLToPath } from "node:url";

import { library } from "@handijitcom/config/vitest";
import { mergeConfig } from "vitest/config";

const lib = fileURLToPath(new URL("./lib/", import.meta.url));

// Every test runs in node (node:sqlite in memory), at 100 % coverage. The logic-free entry
// barrels and the type-only files are measured by the surface tests.
export default mergeConfig(
  library({
    barrels: ["lib/index.ts", "lib/sqlite.ts", "lib/types/**"],
  }),
  {
    resolve: {
      // The published names of this package's entries point at their barrels, as in
      // tsconfig.json: the entries import each other by those names, as consumers do.
      alias: [
        {
          find: /^@handijitcom\/domain-billing-schedule$/,
          replacement: `${lib}index.ts`,
        },
        {
          find: /^@handijitcom\/domain-billing-schedule\/(sqlite)$/,
          replacement: `${lib}$1.ts`,
        },
      ],
    },
  }
);
