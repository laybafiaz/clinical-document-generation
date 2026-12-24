import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

const credentials = process.env.GOOGLE_CREDENTIALS_JSON;
if (credentials) {
  writeFileSync("/tmp/gcp-credentials.json", credentials, { mode: 0o600 });
  process.env.GOOGLE_APPLICATION_CREDENTIALS = "/tmp/gcp-credentials.json";
}

const child = spawn(process.execPath, ["server.js"], { stdio: "inherit", env: process.env });
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});
