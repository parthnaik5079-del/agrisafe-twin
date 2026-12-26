import { defineConfig } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const windows = process.platform === "win32";
const backend = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../backend",
);
const python = windows
  ? "..\\.venv\\Scripts\\python.exe"
  : "../.venv/bin/python";
export default defineConfig({
  testDir: "./e2e",
  timeout: 180000,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:15173",
    channel: "chrome",
    headless: true,
    launchOptions: {
      args: ["--enable-webgl", "--use-gl=angle", "--use-angle=swiftshader"],
    },
  },
  webServer: [
    {
      command:
        python + " -m uvicorn app.main:app --host 127.0.0.1 --port 18000",
      cwd: backend,
      url: "http://127.0.0.1:18000/api/health",
      reuseExistingServer: false,
      env: {
        AGRISAFE_DB: path.join(backend, "playwright-test.sqlite3"),
        AGRISAFE_ORIGINS: "http://127.0.0.1:15173",
      },
      timeout: 60000,
    },
    {
      command: "npm run dev -- --host 127.0.0.1 --port 15173 --strictPort",
      url: "http://127.0.0.1:15173",
      reuseExistingServer: false,
      env: { VITE_API_URL: "http://127.0.0.1:18000" },
      timeout: 60000,
    },
  ],
});
