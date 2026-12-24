import { expect, it } from "vitest";
import { isAbortedNextRequest } from "../../browser/request-failure";

it.each([
  ["http://localhost/knowledge?_rsc=value", {}, "net::ERR_ABORTED", true],
  ["http://localhost/knowledge", { "next-router-prefetch": "1" }, "net::ERR_ABORTED", true],
  ["http://localhost/knowledge", { purpose: "prefetch" }, "net::ERR_ABORTED", true],
  ["http://localhost/knowledge", { "sec-purpose": "prefetch" }, "ERR_ABORTED", true],
  ["http://localhost/knowledge", {}, "net::ERR_ABORTED", false],
  ["http://localhost/knowledge?_rsc=value", {}, "net::ERR_CONNECTION_RESET", false],
  ["http://localhost/knowledge", { purpose: "prefetch" }, "net::ERR_FAILED", false],
  ["http://localhost/knowledge", { rsc: "1" }, "net::ERR_FAILED", false],
  ["http://localhost/knowledge?query=_rsc", {}, "net::ERR_ABORTED", false],
])("classifies only canceled Next requests: %s %s %s", (url, headers, errorText, ignored) => {
  expect(isAbortedNextRequest({ url: () => url, headers: () => headers, failure: () => ({ errorText }) })).toBe(
    ignored,
  );
});
