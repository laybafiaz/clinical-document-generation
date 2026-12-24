import { describe, expect, it } from "vitest";
import { errorFromBody } from "@/lib/client/transport";

describe("errorFromBody", () => {
  it("reads the web app's error envelope", () => {
    expect(errorFromBody({ error: { code: "duplicate_name", message: "Taken.", details: [{ path: "name", message: "Taken." }] } }, 409)).toMatchObject({ code: "duplicate_name", message: "Taken.", field: "name" });
  });
  it("reads existing_name and missing_fields off the web envelope's first detail", () => {
    expect(errorFromBody({ error: { code: "duplicate_name", message: "Taken.", details: [{ path: "name", message: "Taken.", existing_name: "Dose" }] } }, 409)).toMatchObject({ existingName: "Dose" });
    expect(errorFromBody({ error: { code: "incomplete", message: "Add a purpose.", details: [{ path: "description", message: "Add a purpose.", missing_fields: ["description"] }] } }, 422)).toMatchObject({ missingFields: ["description"] });
  });
});
