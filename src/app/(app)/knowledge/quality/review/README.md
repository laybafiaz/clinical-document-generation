# Source review page

This page renders the Quality Review view for active signed-in users.

`page.tsx` checks `knowledge-review` access and renders `ReviewView` inside Suspense. Open `/knowledge/quality/review` for flagged tables and feedback history.

## Changes

New Review page connects the Quality entry to search contract 2.1 review history.
