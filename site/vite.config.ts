import { defineConfig } from "vite";

// Preview hostnames are added per process with __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS.
export default defineConfig({
  server: { host: "0.0.0.0", port: 3000, fs: { allow: [".."] } },
  preview: { host: "0.0.0.0", port: 4173 },
  build: { outDir: "dist", sourcemap: false },
});
