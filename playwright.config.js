const os = require("node:os");
const path = require("node:path");
const { defineConfig } = require("@playwright/test");

const port = 3210;
const databaseFile = path.join(os.tmpdir(), `jobadoodledoo-browser-${process.pid}.sqlite`);

module.exports = defineConfig({
  testDir: "./test/browser",
  timeout: 30_000,
  workers: 1,
  use: { baseURL: `http://127.0.0.1:${port}`, browserName: "chromium", headless: true },
  webServer: {
    command: "node server.js",
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    env: {
      ...process.env,
      PORT: String(port),
      APP_PASSWORD: "browser-test-password",
      SESSION_SECRET: "0123456789abcdef0123456789abcdef",
      DATABASE_FILE: databaseFile,
      DATA_DIR: path.dirname(databaseFile),
      OIDC_ISSUER: "",
      OIDC_CLIENT_ID: "",
      LLM_CREDENTIAL_ENCRYPTION_KEY: ""
    }
  }
});
