import { describe, expect, it } from "vitest";
import { BigQuery } from "@google-cloud/bigquery";
import { bindValue, bigQueryTypes, currentRowsSql, historySql, identifier, insertIfCurrentSql, insertManySql, insertSql, insertUnlessExistsSql } from "@/server/data/bigquery";
import { toDate } from "@/server/data/values";

describe("identifiers and the current-row query", () => {
  it("accepts BigQuery identifiers and rejects anything else", () => {
    expect(identifier("users_versions")).toBe("users_versions");
    expect(identifier("_written_at")).toBe("_written_at");
    for (const bad of ["users;drop", "a b", "1col", "col-name", "", "`x`"]) {
      expect(() => identifier(bad)).toThrow(/identifier/);
    }
  });
  it("builds the last-write-wins query the views used to encode", () => {
    const sql = currentRowsSql("`p.d.users_versions`", { key: "email", columns: ["email", "name", "written_at"] });
    expect(sql).toBe(
      "SELECT email, name, written_at FROM `p.d.users_versions` QUALIFY ROW_NUMBER() OVER (PARTITION BY email ORDER BY written_at DESC) = 1",
    );
    expect(currentRowsSql("`p.d.skill_versions`", { key: "skill_id", columns: ["skill_id"], orderBy: "created_at" })).toContain("ORDER BY created_at DESC");
  });
  it("converts BigQuery timestamp values to Date", () => {
    expect(toDate("2026-10-01T00:00:00.000Z")?.toISOString()).toBe("2026-10-01T00:00:00.000Z");
    expect(toDate({ value: "2026-10-01T01:02:03.000Z" })?.toISOString()).toBe("2026-10-01T01:02:03.000Z");
    expect(toDate(new Date(0))?.getTime()).toBe(0);
    expect(toDate(null)).toBeNull();
    expect(toDate("not a date")).toBeNull();
  });
});

describe("current rows with scope, composite key and sort", () => {
  it("filters immutable columns before the window and sorts after it", () => {
    const sql = currentRowsSql("`p.d.notifications_versions`", {
      key: "id",
      columns: ["id", "title", "read_at", "created_at"],
      scope: { recipient_email: { value: "maya.patel@example.com", type: "STRING" } },
      sort: [{ column: "created_at", direction: "DESC" }],
    });
    expect(sql).toBe(
      "SELECT id, title, read_at, created_at FROM `p.d.notifications_versions` WHERE recipient_email = @recipient_email QUALIFY ROW_NUMBER() OVER (PARTITION BY id ORDER BY written_at DESC) = 1 ORDER BY created_at DESC",
    );
  });
  it("partitions by a composite key and orders by the table's own version column", () => {
    const sql = currentRowsSql("`p.d.document_unit_versions`", { key: ["document_id", "unit_id"], columns: ["unit_id", "body"], orderBy: "written_at" });
    expect(sql).toBe("SELECT unit_id, body FROM `p.d.document_unit_versions` QUALIFY ROW_NUMBER() OVER (PARTITION BY document_id, unit_id ORDER BY written_at DESC) = 1");
    expect(currentRowsSql("`p.d.skill_versions`", { key: "skill_id", columns: ["skill_id"], orderBy: "created_at" })).toContain("ORDER BY created_at DESC) = 1");
  });
  it("ranks by an integer member of a JSON column before the order column, and filters a key to a set", () => {
    const sql = currentRowsSql("`p.d.document_unit_versions`", {
      key: ["document_id", "unit_id"],
      columns: ["unit_id", "body"],
      rankBy: { column: "body", field: "version" },
      within: { column: "document_id", values: ["doc-1", "doc-2"], type: "STRING" },
    });
    expect(sql).toBe(
      "SELECT unit_id, body FROM `p.d.document_unit_versions` WHERE document_id IN UNNEST(@within_document_id) QUALIFY ROW_NUMBER() OVER (PARTITION BY document_id, unit_id ORDER BY SAFE_CAST(JSON_VALUE(body, '$.version') AS INT64) DESC, written_at DESC) = 1",
    );
    expect(
      currentRowsSql("t", { key: "id", columns: ["id"], scope: { a: { value: 1, type: "INT64" } }, within: { column: "b", values: [1], type: "INT64" } }),
    ).toContain("WHERE a = @a AND b IN UNNEST(@within_b)");
    expect(() => currentRowsSql("t", { key: "id", columns: ["id"], rankBy: { column: "body", field: "version'" } })).toThrow(/identifier/i);
    expect(() => currentRowsSql("t", { key: "id", columns: ["id"], within: { column: "a b", values: [], type: "STRING" } })).toThrow(/identifier/i);
  });
  it("refuses identifiers that are not plain names anywhere they appear", () => {
    expect(() => currentRowsSql("t", { key: "id; DROP", columns: ["id"] })).toThrow(/identifier/i);
    expect(() => currentRowsSql("t", { key: "id", columns: ["id"], scope: { "a b": { value: 1, type: "INT64" } } })).toThrow(/identifier/i);
    expect(() => currentRowsSql("t", { key: "id", columns: ["id"], sort: [{ column: "created_at)" }] })).toThrow(/identifier/i);
  });
});

describe("history, insert and multi-row insert SQL", () => {
  it("reads every row in scope, in the requested order, with no window", () => {
    expect(historySql("`p.d.skill_versions`", { columns: ["version", "raw"], scope: { skill_id: { value: "s1", type: "STRING" } }, sort: [{ column: "version", direction: "DESC" }] })).toBe(
      "SELECT version, raw FROM `p.d.skill_versions` WHERE skill_id = @skill_id ORDER BY version DESC",
    );
  });
  it("names one parameter per column, and per column per row for a batch", () => {
    expect(insertSql("`p.d.t`", ["a", "b"])).toBe("INSERT INTO `p.d.t` (a, b) VALUES (@a, @b)");
    expect(insertManySql("`p.d.t`", ["a", "b"], 2)).toBe("INSERT INTO `p.d.t` (a, b) VALUES (@a_0, @b_0), (@a_1, @b_1)");
    expect(insertUnlessExistsSql("`p.d.skill_versions`", ["skill_id", "version"], ["skill_id", "version"])).toBe(
      "INSERT INTO `p.d.skill_versions` (skill_id, version) SELECT @skill_id, @version FROM UNNEST([1]) WHERE NOT EXISTS (SELECT 1 FROM `p.d.skill_versions` WHERE skill_id = @absent_skill_id AND version = @absent_version)",
    );
    expect(insertIfCurrentSql("`p.d.document_versions`", ["id", "audit", "written_at"], "id", "written_at", "written_at")).toBe(
      "INSERT INTO `p.d.document_versions` (id, audit, written_at) SELECT @id, @audit, @written_at FROM UNNEST([1]) WHERE (SELECT written_at FROM `p.d.document_versions` WHERE id = @current_key QUALIFY ROW_NUMBER() OVER (PARTITION BY id ORDER BY written_at DESC) = 1) = @expected_value",
    );
  });
  it("translates the parameter types the client understands, including struct arrays", () => {
    expect(bigQueryTypes({ id: "STRING", n: "INT64", tags: { array: "STRING" }, files: { structArray: { file_id: "STRING", size: "INT64" } } })).toEqual({
      id: "STRING",
      n: "INT64",
      tags: ["STRING"],
      files: [{ file_id: "STRING", size: "INT64" }],
    });
  });
});

describe("bindValue", () => {
  it("stringifies a JSON-typed object", () => {
    expect(bindValue({ a: 1, b: "x" }, "JSON")).toBe('{"a":1,"b":"x"}');
  });
  it("passes through a JSON-typed string unchanged", () => {
    expect(bindValue('{"a":1}', "JSON")).toBe('{"a":1}');
  });
  it("binds a TIMESTAMP, given as a Date or an ISO string, so the BigQuery client sends its value", () => {
    const iso = "2026-10-01T12:34:56.789Z";
    for (const value of [new Date(iso), iso]) {
      const parameter = BigQuery.valueToQueryParameter_(bindValue(value, "TIMESTAMP"), "TIMESTAMP");
      expect(parameter.parameterValue).toEqual({ value: iso });
    }
  });
  it("converts undefined and null to null", () => {
    expect(bindValue(undefined, "STRING")).toBeNull();
    expect(bindValue(null, "INT64")).toBeNull();
  });
  it("passes through plain strings and numbers unchanged", () => {
    expect(bindValue("hello", "STRING")).toBe("hello");
    expect(bindValue(42, "INT64")).toBe(42);
  });
});
