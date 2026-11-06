#!/usr/bin/env bun
/**
 * Ticket E3-3 · issue #15 — the quote rule for a union over the bound,
 * pre-registered in e3-r5-coverage-threshold.html §06.
 *
 * (a) Every E3 stategraph page's masthead states its denominator and what it
 *     excludes, so no rate is ever quoted without its basis.
 * (b) "Never exercised" is banned from the pages' own voice until stubs and
 *     variable state are measured. Round 03's withdrawn sentence survives only
 *     where it is quoted or corrected — in findings, verdict markup, or the
 *     round 04 plan's account of it — never as a page's own assertion.
 * (c) The §06 quotable sentence is present, so the rule this script enforces
 *     is the one the pre-registration declares.
 *
 * Called from verify-conventions.ts, which owns the violation list.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const E3_DIR = join(import.meta.dir, "..", "Plans", "Tech", "experiments", "stategraphs");
const BANNED_PHRASE = /never\s+exercised/i;
const QUOTABLE_SENTENCE =
  "The only sentence allowed for the 352 is “neither observed”: 352 of 470 mutated elements were observed by neither arm.";

/**
 * Contexts that legitimate a mention of round 03's withdrawn sentence.
 *
 * `line` decides quotation (the phrase inside quote marks); `element` decides
 * correction markup. Attribution alone does not: "round 03 established that X
 * is never exercised" is exactly the shape of the withdrawn claim, so naming
 * round 03 does not rescue it.
 */
function isQuoteContext(line: string, element: string, file: string): boolean {
  // Quoted use — "never exercised" inside quotation marks on the line.
  if (/["“”']/i.test(line)) {
    return true;
  }
  // Correction contexts — findings, verdict markup.
  if (/class="(finding|claim)\b/.test(element)) {
    return true;
  }
  if (/corrected|withdrawn|unsupported/i.test(element)) {
    return true;
  }
  // The historical origin: e3-review-03's standfirst is the sentence round 04
  // withdrew. The never-edit rule protects published pages, so the origin is
  // allowed to stand; every later page must quote it instead.
  if (file === "e3-review-03.html" && /class="standfirst"/.test(element)) {
    return true;
  }
  return false;
}

export async function checkE3QuoteRule(
  fail: (where: string, rule: string, message: string) => void,
  rel: (path: string) => string,
): Promise<void> {
  let entries;
  try {
    entries = await readdir(E3_DIR, { withFileTypes: true });
  } catch {
    return; // no stategraphs directory — nothing to check
  }
  for (const entry of entries) {
    if (!entry.isFile() || !/^e3-.*\.html$/.test(entry.name)) {
      continue;
    }
    const file = join(E3_DIR, entry.name);
    const where = rel(file);
    const source = await readFile(file, "utf8");

    // (a) the masthead states the denominator
    const metaRow = source.match(/<div class="meta-row">([\s\S]*?)<\/header>/);
    if (!metaRow || !/Denominator<b>/i.test(metaRow[1] ?? "")) {
      fail(
        where,
        "e3-quote-rule",
        "masthead meta-row carries no Denominator entry — state the denominator and what it excludes (e3-r5-coverage-threshold §06)",
      );
    }

    // (b) the phrase only in quote/correction contexts
    const lines = source.split("\n");
    lines.forEach((line, i) => {
      if (!BANNED_PHRASE.test(line)) {
        return;
      }
      // the element the line sits in: a window wide enough to reach the
      // enclosing block's opening tag and class attribute
      const element = lines.slice(Math.max(0, i - 14), i + 3).join("\n");
      if (!isQuoteContext(line, element, entry.name)) {
        fail(
          where,
          "e3-quote-rule",
          `line ${String(i + 1)}: "never exercised" appears in the page's own voice — quote round 03's withdrawn sentence or use "neither observed" (e3-r5-coverage-threshold §06)`,
        );
      }
    });

    // (c) the quotable sentence pins the rule to the page that declares it
    if (entry.name === "e3-r5-coverage-threshold.html" && !source.includes(QUOTABLE_SENTENCE)) {
      fail(
        where,
        "e3-quote-rule",
        "§06's quotable sentence is missing — the script enforces the pre-registered wording",
      );
    }
  }
}
