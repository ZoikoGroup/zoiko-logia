/**
 * The model writes display maths as \[ … \] and inline maths as \( … \), but
 * remark-math only recognises $$ … $$ — single-dollar maths is disabled because
 * "$" is a currency sign here — and Markdown reads "\[" as an escaped "[", so
 * formulas reached the reader as "[ \text{COGS} = … ]". Rewrite the delimiters
 * outside code spans/blocks, which stay untouched: display maths becomes a
 * $$ block, inline maths becomes $$…$$ on the same line (inline math).
 */
export function normaliseLatexDelimiters(text: string): string {
  return text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part
            .replace(/\\\[([\s\S]+?)\\\]/g, (_m, body: string) => `\n$$\n${body.trim()}\n$$\n`)
            .replace(/\\\(([\s\S]+?)\\\)/g, (_m, body: string) => `$$${body.trim()}$$`),
    )
    .join("");
}

// Typography the model puts inside formulas that KaTeX has no font metrics
// for — each one logged "Unrecognized Unicode character" and/or "No
// character metrics" on EVERY render (the latter unconditionally, so it can
// only be fixed by never handing KaTeX the character). Written as \u escapes
// on purpose: several are invisible spaces that would be unreviewable raw.
const UNIVERSAL: [RegExp, string][] = [
  [/[‐-―⁃−﹘﹣－]/g, "-"], // hyphens, dashes, minus
  [/[  -   　]/g, " "],       // no-break / thin / narrow spaces
  [/[​-‍⁠﻿]/g, ""],                    // zero-width characters
  [/[‘’‚‛′‵]/g, "'"],        // curly single quotes, primes
  [/[“”„‟″]/g, "''"],             // curly double quotes
  [/…/g, "..."],                                      // ellipsis
  [/[•∙]/g, "·"],                           // bullets -> middle dot (supported)
];

// [character, replacement in math mode, replacement inside \text{…}].
const SYMBOLS: [string, string, string][] = [
  ["×", " \\times ", "x"],
  ["÷", " \\div ", "/"],
  ["±", " \\pm ", "+/-"],
  ["≤", " \\le ", "<="],
  ["≥", " \\ge ", ">="],
  // Not "~" in text: LaTeX reads "~" as a non-breaking space.
  ["≈", " \\approx ", "approx. "],
  ["≠", " \\neq ", "!="],
  // KaTeX has no rupee or euro glyph: upright text in math (a bare "Rs" would
  // render as italic variables), plain text inside \text{…}.
  ["₹", "\\text{Rs. }", "Rs. "],
  ["€", "\\text{EUR }", "EUR "],
];

/** Split a formula into math and \text{…} (\textbf, \textit, …) runs,
 * honouring nested braces, so symbols get the right replacement per mode. */
function splitTextRuns(formula: string): { text: boolean; value: string }[] {
  const runs: { text: boolean; value: string }[] = [];
  const opener = /\\text[a-z]*\{/g;
  let cursor = 0;
  while (opener.exec(formula) !== null) {
    let depth = 1;
    let end = opener.lastIndex;
    while (end < formula.length && depth > 0) {
      if (formula[end] === "\\") end += 1; // skip the escaped character
      else if (formula[end] === "{") depth += 1;
      else if (formula[end] === "}") depth -= 1;
      end += 1;
    }
    runs.push({ text: false, value: formula.slice(cursor, opener.lastIndex) });
    runs.push({ text: true, value: formula.slice(opener.lastIndex, end - 1) });
    runs.push({ text: false, value: "}" });
    cursor = end;
    opener.lastIndex = end;
  }
  runs.push({ text: false, value: formula.slice(cursor) });
  return runs;
}

/** Words written straight into a formula ("Net Working Capital = Current
 * Assets - Current Liabilities") lost their spaces in maths mode and read as
 * "NetWorkingCapital" in slanted letters (platform review, Dec 2026). A run of
 * two or more words is set as text; single letters and commands are maths. */
const WORD_RUN = /(?<![\\A-Za-z])[A-Za-z]{2,}(?: +[A-Za-z]{2,})+(?![A-Za-z{])/g;
const STYLED_GROUP = /\\(?:mathbf|mathrm|mathit|operatorname|textbf|textit|mbox|begin|end)\s*\{[^{}]*$/;

function wordsAsText(math: string): string {
  return math.replace(WORD_RUN, (words, offset: number) =>
    STYLED_GROUP.test(math.slice(0, offset)) ? words : `\\text{${words}}`,
  );
}

/** Make a formula KaTeX-safe: no character KaTeX cannot draw. */
// The model sometimes doubles the backslash of a command ("\\\\text{₹}"); in
// LaTeX "\\\\" is a line break, so the rest printed as the letters "textRs.".
const DOUBLED_COMMAND = /\\\\(?=(?:text|textbf|mathbf|mathrm|frac|dfrac|tfrac|times|cdot|div|sqrt|left|right|quad|qquad|approx|le|ge|neq|pm)\b)/g;

export function cleanMathText(formula: string): string {
  const repaired = formula
    .replace(DOUBLED_COMMAND, "\\")
    // Markdown bold typed inside a formula showed as "∗∗Rs. 40,00,000∗∗".
    .replace(/\*\*([^*]+)\*\*/g, "\\mathbf{$1}");
  const universal = UNIVERSAL.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), repaired);
  return splitTextRuns(universal)
    .map(({ text, value }) => {
      const drawn = SYMBOLS.reduce((out, [symbol, inMath, inText]) => out.split(symbol).join(text ? inText : inMath), value);
      return text ? drawn : wordsAsText(drawn);
    })
    .join("")
    // A bare % starts a LaTeX comment: "\mathbf{11.10 %}" dropped the closing
    // brace, the formula failed and the reader saw raw LaTeX. Always a percent.
    .replace(/(?<!\\)%/g, "\\%");
}

/** Display formulas that break lines with \\\\ outside any environment: KaTeX
 *  ignores the break ("\\\\ does nothing in display mode") and warns. Inside
 *  a gathered block each line shows, centred. */
export function wrapDisplayLineBreaks(formula: string): string {
  return /\\\\/.test(formula) && !/\\begin\{/.test(formula)
    ? `\\begin{gathered}${formula}\\end{gathered}`
    : formula;
}
