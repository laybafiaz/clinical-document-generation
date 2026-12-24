# Server authentication and access

These modules validate identities, issue signed sessions and enforce page and action grants before protected content is served.

- `gate.ts`: pre-render request decisions for pages and APIs.
- `principal.ts`: signed request identity.
- `iap.ts`: IAP assertion validation.
- `login.ts`: sign-in handling.
- `session.ts`: signed cookies and expiry.
- `responses.ts`: session payload construction.
- `rbac.ts`: canonical personas and page/action grants.
- `demo.ts`: development sign-in roster.

Use `principalFromRequest` in server handlers and `gate` through `src/proxy.ts`. Use `canPage` and `canDo` for persona grants; production sign-in retains IAP.

## Changes

Sources and Review now permit all canonical signed-in personas; Standards retains reader roles and Benchmarks is administrator-only.
The request gate protects Knowledge images and checks restricted child pages before rendering.

The `benchmark.read` action is restricted to the canonical administrator persona. The existing `knowledge-benchmarks` page permission has the same restriction.
