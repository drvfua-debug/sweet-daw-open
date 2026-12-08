import { chmod, copyFile, mkdir } from "node:fs/promises";
import { build } from "esbuild";

const skillSource = ".agents/skills/sweet-daw-audio";
const packagedSkill = "cli/dist/skills/sweet-daw-audio";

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
await mkdir(`${packagedSkill}/agents`, { recursive: true });
await Promise.all([
  chmod("cli/dist/index.cjs", 0o755),
  copyFile("LICENSE", "cli/dist/LICENSE"),
  copyFile(`${skillSource}/SKILL.md`, "cli/dist/SKILL.md"),
  copyFile(`${skillSource}/SKILL.md`, `${packagedSkill}/SKILL.md`),
  copyFile(`${skillSource}/agents/openai.yaml`, `${packagedSkill}/agents/openai.yaml`),
]);
