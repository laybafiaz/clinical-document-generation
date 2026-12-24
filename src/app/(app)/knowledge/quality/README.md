# Quality pages

Quality groups source feedback review and the Benchmarks entry. Its index sends readers to Review.

- `page.tsx`: guards `/knowledge/quality` and redirects to Review.
- `review/`: flagged tables and recorded feedback.
- `benchmarks/`: administrator-only dashboard and private galleries.

Open `/knowledge/quality/review` to inspect source feedback or `/knowledge/quality/benchmarks` as an administrator.

## Changes

New Quality routes expose Review and provide benchmark views through the independent benchmark adapter.
