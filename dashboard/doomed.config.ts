import { defineConfig } from "doomed";

export default defineConfig({
  id: "dev.tabularasa.dashboard",
  name: "Removals",
  version: "0.1.0",
  entry: "src/app.tsx",
  server: "/", // the Worker that serves this page also answers its /sync calls
  window: { width: 1100, height: 860 },
});
