# Knowledge menu pages

These server pages provide the Knowledge menu’s Sources, Standards and Quality entry points. Page guards run before their content renders.

- `layout.tsx`: verifies the signed-in principal for this route tree.
- `page.tsx`: sends `/knowledge` to Sources.
- `sources/`: catalog, search and source reader.
- `standards/`: ALPHA Style, Compliance and Legal views.
- `quality/`: Review and Benchmarks.

Open `/knowledge` after sign-in. Sources and Review allow active signed-in users; Standards keeps reader roles, and Benchmarks permits only the canonical administrator.

## Changes

New page tree adds the Knowledge menu and guarded child routes.
