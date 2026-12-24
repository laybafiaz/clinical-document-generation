import { config } from "./config";

// Called once at server start. Next only logs a failed instrumentation hook
// and would otherwise answer 500 to every request, so an invalid
// configuration ends the process instead.
export function verifyConfiguration(): void {
  try {
    config();
  } catch (error) {
    console.error(JSON.stringify({ at: new Date().toISOString(), fatal: "configuration", error: error instanceof Error ? error.message : String(error) }));
    process.exit(1);
  }
}
