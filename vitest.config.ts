import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: {
    environment: "node",
    include: ["**/__tests__/**/*.test.ts", "**/*.test.ts"],
    exclude: ["node_modules", ".opencode", ".next"],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
      // Mock Next.js server-only guard so tests can import server modules
      "server-only": path.resolve(__dirname, "__mocks__/server-only.ts"),
    },
  },
});
