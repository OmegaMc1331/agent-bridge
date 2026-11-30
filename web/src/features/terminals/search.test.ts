import { describe, expect, it } from "vitest";

import { MAX_PATTERN_LENGTH, hasNestedRepetition, patternProblem } from "./search";

describe("terminal search patterns", () => {
  it("refuse repetitions that can take exponential time", () => {
    for (const pattern of [
      "(a+)+",
      "(a*)*",
      "(\\w+\\s?)*",
      "(a|aa)+",
      "((ab)+)+",
      "(?:x+y)+",
      "(a{2,})+",
      "(?<word>\\w+)+$",
      "(([a-z])+.)+[A-Z]",
    ]) {
      expect(hasNestedRepetition(pattern), pattern).toBe(true);
    }
  });

  it("accept ordinary expressions", () => {
    for (const pattern of [
      "a+b+",
      "(ab)+",
      "(a+)?",
      "[(+]+",
      "\\(a+\\)+",
      "(a+){2}",
      "error|warning",
      "^\\d{4}-\\d{2}-\\d{2}",
      "(?=x+)y",
      "colou?r",
    ]) {
      expect(hasNestedRepetition(pattern), pattern).toBe(false);
    }
  });

  it("explain why a search cannot run", () => {
    expect(patternProblem("(a+)+", false)).toBeNull();
    expect(patternProblem("(a+)+", true)).toMatch(/freeze/);
    expect(patternProblem("(", true)).toMatch(/not a valid/);
    expect(patternProblem("(a)\\1", true)).toMatch(/Back-references/);
    expect(patternProblem("(?<x>a)\\k<x>", true)).toMatch(/Back-references/);
    expect(patternProblem("x".repeat(MAX_PATTERN_LENGTH + 1), false)).toMatch(/limited/);
    expect(patternProblem("error \\d+", true)).toBeNull();
  });
});
