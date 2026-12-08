import { chmod, copyFile } from "node:fs/promises";
import { build } from "esbuild";

await Promise.all([
  build({
    entryPoints: ["cli/index.ts"],
    outfile: "cli/dist/index.cjs",
    bundle: true,
    platform: "node",
    target: "node22",
    external: ["playwright-core"],
    banner: { js: "#!/usr/bin/env node" },
  }),
  build({
    entryPoints: ["cli/browser.ts"],
    outfile: "cli/dist/browser.js",
    bundle: true,
    platform: "browser",
    target: "es2022",
    define: { "process.env.NODE_ENV": '"production"' },
  }),
]);
await chmod("cli/dist/index.cjs", 0o755);
await copyFile("LICENSE", "cli/dist/LICENSE");
await copyFile(".agents/skills/sweet-daw-audio/SKILL.md", "cli/dist/SKILL.md");
