import { describe, expect, it } from "vitest";
import { MAX_REPLY, MAX_VALUE, parseReply, readBack, type ReplyDecision } from "@/lib/decisionReply";
import { optionsFor } from "@/lib/decisions";

// Synthetic: three decisions for the invented product XY-1234. 1 takes a value, 2 has no source, 3 was found
// not applicable by the agents.
const DECISIONS: ReplyDecision[] = [
  { number: 1, sectionId: "strength", options: optionsFor("missing_input", "strength") },
  { number: 2, sectionId: "background", options: optionsFor("no_source", undefined) },
  { number: 3, sectionId: "strength-bridging", options: optionsFor("found_not_applicable", undefined) },
];
const parse = (reply: string) => parseReply(reply, DECISIONS);

describe("parseReply", () => {
  it("reads numbered pairs on one line: a value, then a keyword", () => {
    expect(parse("1. 10 mg 2. not applicable")).toEqual({
      read: [
        { number: 1, sectionId: "strength", option: "supply_value", value: "10 mg" },
        { number: 2, sectionId: "background", option: "not_applicable" },
      ],
      unread: [],
      skipped: [],
    });
  });

  it("reads one answer per line, with ')' and ':' markers, and keeps a value exactly as typed", () => {
    const parsed = parse("1)  XY-1234 5 mg film-coated tablet \n2: Retry\n3. Mark not applicable");
    expect(parsed.read).toEqual([
      { number: 1, sectionId: "strength", option: "supply_value", value: "XY-1234 5 mg film-coated tablet" },
      { number: 2, sectionId: "background", option: "retry" },
      { number: 3, sectionId: "strength-bridging", option: "not_applicable" },
    ]);
  });

  it("matches the option's exact text or id first, ignoring case and a trailing full stop", () => {
    expect(parse("2. ADD A SOURCE.").read[0].option).toBe("add_source");
    expect(parse("2. i'll write it myself").read[0].option).toBe("write_myself");
    expect(parse("2. I’ll write it myself").read[0].option).toBe("write_myself");
    expect(parse("2. not_applicable").read[0].option).toBe("not_applicable");
    expect(parse("2. write myself").read[0].option).toBe("write_myself");
  });

  it("matches keywords: n/a, na, not applicable, retry, try again, myself", () => {
    for (const word of ["n/a", "N/A", "na", "not applicable", "Not-applicable"]) expect(parse(`2. ${word}`).read[0].option).toBe("not_applicable");
    for (const word of ["retry", "try again", "Redraft!"]) expect(parse(`2. ${word}`).read[0].option).toBe("retry");
    expect(parse("2. myself").read[0].option).toBe("write_myself");
    // A keyword wins over a value, for a decision that takes one.
    expect(parse("1. n/a").read[0]).toEqual({ number: 1, sectionId: "strength", option: "not_applicable" });
  });

  it("leaves a skipped decision open, as skipped rather than read", () => {
    expect(parse("1. skip 2. later")).toEqual({ read: [], unread: [], skipped: [1, 2] });
  });

  it("takes a value in quotes or after 'value:' as it is, keywords and numbers included", () => {
    expect(parse('1. "N/A" 2. retry').read).toEqual([
      { number: 1, sectionId: "strength", option: "supply_value", value: "N/A" },
      { number: 2, sectionId: "background", option: "retry" },
    ]);
    expect(parse('1. "take 2. tablets" 2. retry').read[0].value).toBe("take 2. tablets");
    expect(parse("1. “5 mg; retry”").read[0].value).toBe("5 mg; retry");
    expect(parse("1. value: n/a").read[0].value).toBe("n/a");
    expect(parse("1. Supply the value: 10 mg").read[0].value).toBe("10 mg");
    expect(parse('1. supply = "10 mg"').read[0].value).toBe("10 mg");
  });

  it("keeps a quoted value after 'value:' or 'supply:' whole, a marker inside it included", () => {
    expect(parse('1. value: "take 2. tablets" 2. retry')).toEqual({
      read: [
        { number: 1, sectionId: "strength", option: "supply_value", value: "take 2. tablets" },
        { number: 2, sectionId: "background", option: "retry" },
      ],
      unread: [],
      skipped: [],
    });
    expect(parse('1. Supply the value: "5 mg; 3. n/a" 2. retry').read.map((item) => item.value ?? item.option)).toEqual(["5 mg; 3. n/a", "retry"]);
    expect(parse("1. supply = “10 mg, 2. 20 mg” 2. retry").read.map((item) => item.value ?? item.option)).toEqual(["10 mg, 2. 20 mg", "retry"]);
    // A quote that does not follow the prefix is no quoted value: the marker after it still starts an answer.
    const unquotedValue = parse('1. take "two 2. tablets"');
    expect(unquotedValue.read).toEqual([{ number: 1, sectionId: "strength", option: "supply_value", value: 'take "two' }]);
    expect(unquotedValue.unread.map((item) => item.number)).toEqual([2]);
  });

  it("does not split on a number inside a value that is not followed by a marker and a space", () => {
    expect(parse("1. 2.5 mg").read[0].value).toBe("2.5 mg");
    expect(parse("1. 10 mg/5 mL, 2. retry").read.map((item) => item.value ?? item.option)).toEqual(["10 mg/5 mL", "retry"]);
    expect(parse("1. Version 1.2 2. retry").read[0].value).toBe("Version 1.2");
  });

  it("reports an ambiguous value as unread rather than guessing", () => {
    const parsed = parse("1. 10 mg or n/a 2. retry");
    expect(parsed.read).toEqual([{ number: 2, sectionId: "background", option: "retry" }]);
    expect(parsed.unread).toEqual([expect.objectContaining({ number: 1, reason: "ambiguous", text: "10 mg or n/a" })]);
    expect(parse("1. not applicable to adults").unread[0].reason).toBe("ambiguous");
    expect(parse("1. retry with 10 mg").unread[0].reason).toBe("ambiguous");
  });

  it("reports what matches no option of a decision that takes no value", () => {
    const parsed = parse("2. 10 mg 3. retry");
    expect(parsed.read).toEqual([]);
    expect(parsed.unread.map((item) => [item.number, item.reason])).toEqual([
      [2, "no_match"],
      [3, "not_offered"],
    ]);
    expect(parse('2. "10 mg"').unread[0].reason).toBe("value_not_taken");
  });

  it("reports unknown numbers, numbers given twice, empty answers and text before the first number", () => {
    expect(parse("9. retry").unread[0]).toMatchObject({ number: 9, reason: "unknown_number" });
    const twice = parse("2. retry 2. n/a 1. 5 mg");
    expect(twice.read).toEqual([{ number: 1, sectionId: "strength", option: "supply_value", value: "5 mg" }]);
    expect(twice.unread.map((item) => [item.number, item.reason])).toEqual([
      [2, "answered_twice"],
      [2, "answered_twice"],
    ]);
    expect(parse("1. 2. retry").unread[0]).toMatchObject({ number: 1, reason: "empty" });
    expect(parse("Here you go: 1. 5 mg").unread[0]).toMatchObject({ number: null, reason: "no_number", text: "Here you go:" });
    expect(parse("5 mg").unread[0]).toMatchObject({ number: null, reason: "no_number" });
    expect(parse("1. supply the value").unread[0].reason).toBe("value_missing");
    expect(parse("1. value:").unread[0].reason).toBe("value_missing");
    expect(parse("")).toEqual({ read: [], unread: [], skipped: [] });
  });

  it("holds the reply and each value to their limits, without echoing a long reply", () => {
    const tooLong = parse("1. " + "x".repeat(MAX_REPLY));
    expect(tooLong.unread).toEqual([expect.objectContaining({ reason: "reply_too_long", text: "" })]);
    expect(parse("1. " + "y".repeat(MAX_VALUE + 1)).unread[0].reason).toBe("value_too_long");
    expect(parse("1. " + "y".repeat(MAX_VALUE)).read[0].value).toHaveLength(MAX_VALUE);
  });

  it("does not take a four-digit number as a marker", () => {
    expect(parse("1. Batch 2024. 2. retry").read.map((item) => item.number)).toEqual([1, 2]);
    expect(parse("1. Batch 2024. 2. retry").read[0].value).toBe("Batch 2024.");
  });
});

describe("readBack", () => {
  it("says exactly what was read, left open and not read", () => {
    expect(readBack(parse("1. 10 mg 2. 10 mg or n/a"))).toBe("Read: 1 → Supply the value '10 mg'. Not read: 2 (no matching option).");
    expect(readBack(parse("1. 10 mg or n/a 2. skip 3. n/a"))).toBe("Read: 3 → Mark not applicable. Left open: 2. Not read: 1 (ambiguous).");
    expect(readBack(parse(""))).toBe("Nothing to read.");
  });
});
