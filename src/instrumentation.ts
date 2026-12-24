// Next calls register() once when the server starts. On the Node runtime the
// configuration is read right away (src/server/startup.ts), so a misconfigured
// revision never takes traffic. The edge bundle of this file does nothing.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { verifyConfiguration } = await import("@/server/startup");
    verifyConfiguration();
  }
}
