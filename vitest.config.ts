import path from "node:path";
import type { ViteUserConfigExport } from "vitest/config";

export default {
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
  test: {
    environment: "node",
    exclude: ["**/node_modules/**", "**/.codex_backups/**", "**/tmp_audio_checks/**", "**/.next/**", "**/out/**"],
  },
} satisfies ViteUserConfigExport;
