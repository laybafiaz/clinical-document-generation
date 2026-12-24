// Stand-in for the `server-only` package under vitest: the real module throws
// outside a React server bundle. Our server modules do not import it (the
// boundary is an ESLint rule), but third-party code might.
export {};
