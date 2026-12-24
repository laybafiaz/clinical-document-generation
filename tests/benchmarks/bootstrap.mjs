// Supply Next's server-only marker when the fixture runs outside its compiler.
import { registerHooks } from "node:module";
registerHooks({
  resolve(specifier, context, nextResolve) {
    const target =
      specifier === "server-only"
        ? new URL("../../node_modules/next/dist/compiled/server-only/empty.js", import.meta.url).href
        : specifier;
    return nextResolve(target, context);
  },
});
