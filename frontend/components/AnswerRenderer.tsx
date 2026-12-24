"use client";

import { useEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import dynamic from "next/dynamic";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { cleanMathText, normaliseLatexDelimiters, wrapDisplayLineBreaks } from "@/lib/math-delimiters";
import { indianiseRupeeAmounts } from "@/lib/number-format";
import type { Root } from "mdast";
import { CheckCircle2, Copy, Download, Table2 } from "lucide-react";
import type { CalculationResult, VerifiedChartSpec, VisualizationSpec } from "@/lib/api";
import { remarkAnswerLineBreaks } from "@/lib/answer-markdown";
import { waterfallSeries } from "@/lib/waterfall";
import { cssVar } from "@/lib/css-var";
import { GraphRendererAdapter } from "@/components/visualization/GraphRendererAdapter";
import { FlowRendererAdapter } from "@/components/visualization/FlowRendererAdapter";
import { GraphErrorBoundary, RelationshipTableFallback } from "@/components/visualization/GraphErrorBoundary";
// Aliased: the local ChartRenderer below draws a ```chart fenced block, while
// this one draws a typed VisualizationSpec. Both are kept.
import { ChartRenderer as SpecChartRenderer } from "@/components/visualization/charts/ChartRenderer";
import { extraChartKind } from "@/components/visualization/charts/extraCharts";
import { ChartErrorBoundary } from "@/components/visualization/charts/ChartErrorBoundary";
import { checkChartValidity, normalizeVisualizationSpec } from "@/components/visualization/charts/chartValidity";
import { familyFor } from "@/components/visualization/registry";
import {
  canvasElementToPngBlob,
  downloadBlob,
  safeDownloadName,
  svgElementToPngBlob,
  tableElementToRows,
  tableRowsToTsv,
  writeImageToClipboard,
  writeTextToClipboard,
  REF_MARKER,
} from "@/lib/presentation";

// echarts-for-react touches the DOM (canvas), so load it client-only.
const ReactECharts = dynamic(() => import("echarts-for-react"), { ssr: false });
/**
 * Renders a Kriton answer. Text is rendered as Markdown (so tables, bullet
 * lists, bold, and headings display properly, like ChatGPT). A fenced
 * ```mermaid block becomes a diagram (flowchart, org chart, mind map, …), and
 * a fenced ```chart block (JSON) becomes a real data chart (bar / line / pie /
 * sankey) via Apache ECharts. Citations, risk badge and everything else are
 * unchanged.
 */

type Segment =
  | { type: "text"; content: string }
  | { type: "mermaid"; content: string }
  | { type: "chart"; content: string };
function KpiTile({ viz }: { viz: VisualizationSpec }) {
  if (viz.value == null) return null;
  return (
    <section className="my-4 min-w-0 overflow-hidden rounded-2xl border border-line bg-panel shadow-sm">
      <header className="flex items-center justify-between p-3 sm:p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">{viz.label ?? "Metric"}</p>
        <span className="rounded-full bg-soft px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted">KPI</span>
      </header>
      <div className="border-t border-line p-3 sm:p-4">
      <p className="mt-1 text-2xl font-bold text-ink">
        {viz.value.toLocaleString()}
        {viz.unit && <span className="ml-1 text-base font-semibold text-muted">{viz.unit}</span>}
      </p>
      {viz.summary && <p className="mt-2 text-xs leading-5 text-muted">{viz.summary}</p>}
      </div>
    </section>
  );
}

// TABLE_ADAPTER — a plain HTML table, no chart engine involved. Real rows
// straight from EvidenceModel.observations (orchestrator.py's
// _build_table_spec), never LLM-authored markdown.
function TableViz({ viz }: { viz: VisualizationSpec }) {
  if (!viz.columns.length || !viz.rows.length) return null;
  return (
    <section className="my-4 min-w-0 overflow-hidden rounded-2xl border border-line bg-panel shadow-sm">
      <header className="flex items-center justify-between p-3 sm:p-4"><h4 className="text-sm font-semibold text-ink">Data table</h4><span className="rounded-full bg-soft px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted">Table</span></header>
      <div className="min-w-0 overflow-x-auto border-t border-line p-3 sm:p-4"><table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr>
            {viz.columns.map((col) => (
              <th key={col} className="border border-line px-3 py-2 font-semibold text-ink">
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {viz.rows.map((row, i) => (
            <tr key={i}>
              {viz.columns.map((col) => (
                <td key={col} className="border border-line px-3 py-2 align-top text-ink">
                  {row[col] ?? ""}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table></div>
      {viz.summary && <p className="truncate border-t border-line px-3 py-2 text-[11px] text-muted sm:px-4">{viz.summary}</p>}
    </section>
  );
}

export function VisualizationRenderer({ viz: rawViz }: { viz: VisualizationSpec }) {
  const viz = normalizeVisualizationSpec(rawViz);
  // Defensive re-check before any family-specific rendering: catches specs
  // whose shape has drifted from what this frontend build expects (e.g. an
  // old payload persisted to localStorage before a field existed). Only
  // ChartRenderer used to consult this — KPI/TABLE/EVIDENCE_GRAPH/
  // PROCESS_FLOW had no equivalent gate.
  const validity = checkChartValidity(viz);
  if (validity === "EMPTY") {
    return <p className="my-4 text-xs text-muted">No data available for this visualization.</p>;
  }
  if (validity === "STRUCTURALLY_INVALID") {
    const isGraphLike = viz.type === "EVIDENCE_GRAPH" || viz.type === "PROCESS_FLOW";
    return (
      <div className="my-4 min-w-0 overflow-hidden rounded-2xl border border-line bg-panel shadow-sm">
        <div className="p-3 sm:p-4">
          <p className="mb-2 text-xs leading-5 text-muted">
            This visualization&apos;s saved data no longer matches what a {viz.type.toLowerCase().replace(/_/g, " ")} needs.
          </p>
          {isGraphLike && <RelationshipTableFallback nodes={viz.nodes} edges={viz.edges} />}
        </div>
      </div>
    );
  }

  switch (familyFor(viz.type)) {
    case "table":
      // A table the user typed for a named chart is drawn as that chart;
      // SpecChartRenderer's "View as table" still shows the exact rows.
      if (extraChartKind(viz)) return <SpecChartRenderer viz={viz} />;
      return (
        <ChartErrorBoundary viz={viz} renderer="TABLE_ADAPTER">
          <TableViz viz={viz} />
        </ChartErrorBoundary>
      );
    case "kpi":
      return (
        <ChartErrorBoundary viz={viz} renderer="KPI_TILE">
          <KpiTile viz={viz} />
        </ChartErrorBoundary>
      );
    case "chart":
      return <SpecChartRenderer viz={viz} />;
    case "graph":
      return (
        <div className="min-w-0">
          <GraphRendererAdapter nodes={viz.nodes} edges={viz.edges} preferredEngine={viz.graph_engine} capabilityId={viz.capability_id} />
          {viz.summary && <p className="mt-1 px-1 text-xs leading-5 text-muted">{viz.summary}</p>}
        </div>
      );
    case "flow":
      return (
        <div className="min-w-0">
          <GraphErrorBoundary
            category="flow"
            failedRenderer="flow"
            fallbackRenderer="table"
            fallback={<RelationshipTableFallback nodes={viz.nodes} edges={viz.edges} />}
          >
            <FlowRendererAdapter
              nodes={viz.nodes}
              edges={viz.edges}
              interactive={viz.interactive}
              preferredEngine={viz.flow_engine}
              capabilityId={viz.capability_id}
            />
          </GraphErrorBoundary>
          {viz.summary && <p className="mt-1 px-1 text-xs leading-5 text-muted">{viz.summary}</p>}
        </div>
      );
  }
}


/**
 * Safety net: strip any inline citation markers the model still slips into the
 * answer text (e.g. "[REF-1]", "[REF-2, REF-5]", "[1]"). Sources are shown in
 * the separate Sources panel, so the answer body should read cleanly. Also
 * tidies up the leftover spaces/punctuation the removal leaves behind.
 */
export function stripInlineRefs(text: string): string {
  return dropEmptySourceColumns(
    text
      // The word that pointed at the marker goes with it: "apply the criteria
      // in [REF-3] and…" read "criteria in and…".
      .replace(REF_POINTER, "")
      // A dash that introduced the marker: '"…define working capital." – [REF-3]'
      // left a dangling "–" after each quote.
      .replace(REF_DASH, "")
      .replace(REF_MARKER, "")
      // "the balance sheet ([REF-2])" left "the balance sheet ()".
      .replace(/[ \t]*\(\s*[,;]?\s*\)/g, "")
      .replace(/[ \t]+([.,;:])/g, "$1")
      .replace(/[ \t]{2,}/g, " "),
  );
}

const REF_POINTER =
  /[ \t]+(?:in|from|see|per|under|according\s+to|as\s+(?:stated|shown|set\s+out)\s+in|cited\s+in)(?=\s*(?:\[\s*(?:REF[\s\-‐-―]?)?\d+|\(\s*REF[\s\-‐-―]?\d+))/gi;
const REF_DASH = /[ \t]*[–—][ \t]*(?=\[\s*(?:REF[\s\-‐-―]?)?\d+|\(\s*REF[\s\-‐-―]?\d+)/gi;
const SOURCE_HEADING =/^\s*(?:sources?|refs?|references?|citations?)\s*$/i;

/** A table's Source column whose cells were only citation markers is empty
 *  once they are removed; it is dropped rather than shown blank. */
function dropEmptySourceColumns(text: string): string {
  const lines = text.split("\n");
  const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|");
  const isSeparator = (line: string) => cells(line).every((c) => /^\s*:?-{2,}:?\s*$/.test(c));
  for (let start = 0; start < lines.length; start++) {
    if (!lines[start].trim().startsWith("|") || !lines[start + 1] || !isSeparator(lines[start + 1])) continue;
    let end = start + 2;
    while (end < lines.length && lines[end].trim().startsWith("|")) end++;
    const header = cells(lines[start]);
    const body = lines.slice(start + 2, end).map(cells);
    const empty = header
      .map((h, i) => (SOURCE_HEADING.test(h) && body.length > 0 && body.every((row) => !(row[i] ?? "").trim()) ? i : -1))
      .filter((i) => i >= 0);
    if (empty.length && empty.length < header.length) {
      for (let row = start; row < end; row++) {
        lines[row] = "| " + cells(lines[row]).filter((_, i) => !empty.includes(i)).map((c) => c.trim()).join(" | ") + " |";
      }
    }
    start = end - 1;
  }
  return lines.join("\n");
}

function normaliseMathUnicode() {
  return (tree: Root) => {
    type MathNode = {
      type: string;
      value?: string;
      children?: MathNode[];
      data?: { hChildren?: HastNode[] };
    };
    type HastNode = { type: string; value?: string; children?: HastNode[] };
    const cleanHast = (display: boolean) => (node: HastNode) => {
      if (node.type === "text" && node.value) {
        const cleaned = cleanMathText(node.value);
        node.value = display ? wrapDisplayLineBreaks(cleaned) : cleaned;
      }
      node.children?.forEach(cleanHast(display));
    };
    const visit = (node: MathNode) => {
      if ((node.type === "inlineMath" || node.type === "math") && node.value) {
        const cleaned = cleanMathText(node.value);
        node.value = node.type === "math" ? wrapDisplayLineBreaks(cleaned) : cleaned;
        // mdast-util-math copies the formula into data.hChildren while
        // parsing (display maths nests it as pre > code > text), and
        // rehype-katex renders THAT copy — cleaning only node.value left
        // KaTeX warning on every render.
        node.data?.hChildren?.forEach(cleanHast(node.type === "math"));
      }
      node.children?.forEach(visit);
    };
    visit(tree as MathNode);
  };
}

/** Put the ₹ sign back into rendered formulas. KaTeX has no metrics for ₹, so
 * cleanMathText() hands it "Rs. " to keep the console free of warnings; the
 * reader should still see the same ₹ the prose uses. Only the visual
 * .katex-html output changes — the MathML copy is left for screen readers. */
function restoreRupeeInFormulas() {
  type HastElement = {
    type: string;
    value?: string;
    properties?: { className?: unknown };
    children?: HastElement[];
  };
  const swap = (node: HastElement) => {
    if (node.type === "text" && node.value) node.value = node.value.replace(/\bRs\.\s?/g, "₹");
    node.children?.forEach(swap);
  };
  const visit = (node: HastElement) => {
    const classes = node.properties?.className;
    if (Array.isArray(classes) && classes.includes("katex-html")) swap(node);
    else node.children?.forEach(visit);
  };
  return (tree: unknown) => visit(tree as HastElement);
}

/** A pipe-delimited table row: `| a | b |`, with optional leading spaces. */
const TABLE_ROW = /^ {0,3}\|.*\|\s*$/;
/** The `|---|:--:|` line that turns pipe rows into a real table. It needs at
 * least one dash: a blank spacer row `| | |` matched too, so a balance sheet
 * with spacer rows was split into fragments shown as raw pipes (19 Nov 2026). */
const TABLE_RULE = /^ {0,3}\|(?=[^\n]*-)[\s:|-]+\|\s*$/;

/**
 * Make GFM tables render as tables.
 *
 * GitHub-flavoured Markdown only recognises a table when it STARTS A BLOCK, so
 * a table written immediately under its heading —
 *
 *     5. Quick-look sample of the Reconciliation table
 *     | Metric | Calculated | Reported |
 *     |--------|------------|----------|
 *
 * — is absorbed into the preceding paragraph and shown to the reader as rows of
 * literal pipe characters. The model does this often, and the answer looks
 * broken even though the content is right.
 *
 * A blank line is inserted before the table (and after it, so a following
 * paragraph is not swallowed). Rows indented four or more spaces are also
 * de-indented: at that depth Markdown treats them as a code block, and a code
 * block of pipes is never what was meant.
 */
export function normaliseMarkdownTables(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const deindented = line.replace(/^\s+(?=\|)/, "");
    const isRow = TABLE_ROW.test(deindented);

    // A table proper needs a rule line directly under its header row, so only
    // treat this as the start of one when the next line is that rule.
    const startsTable =
      isRow && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1].replace(/^\s+(?=\|)/, ""));

    if (startsTable) {
      const previous = out[out.length - 1];
      if (previous !== undefined && previous.trim() !== "") out.push("");
    }

    if (isRow) {
      out.push(indentSubItemCells(deindented));
      // Close the block when the next line is neither a row nor already blank.
      const next = lines[i + 1];
      const nextIsRow = next !== undefined && TABLE_ROW.test(next.replace(/^\s+(?=\|)/, ""));
      if (next !== undefined && !nextIsRow && next.trim() !== "") out.push("");
      continue;
    }

    out.push(line);
  }

  return out.join("\n");
}

/**
 * A table cell written as a sub-item ("– Rent" under "Operating expenses") is
 * shown as "Rent", indented, without the dash. Non-breaking spaces, because
 * Markdown trims ordinary spaces at the start of a cell. A minus amount
 * ("- 5,000", "- (5,000)"), a lone dash placeholder and the rule line are
 * left alone.
 */
export function indentSubItemCells(row: string): string {
  return row.replace(/\|(\s*)[–—-]\s+(?=[^\s\d(|])/g, "|$1    ");
}

// ── Figure toolbar ───────────────────────────────────────────────────────────
// Charts, diagrams and tables all get the same small action row, so a user
// learns one control surface rather than three. Each button owns a short-lived
// status: an export that silently succeeds reads as one that did nothing, and
// clipboard/rasterization failures are real (permissions, browser support) and
// must be visible rather than swallowed.

type FigureAction = {
  key: string;
  label: string;
  doneLabel: string;
  icon: typeof Copy;
  onClick: () => void | Promise<void>;
};

function FigureToolbar({ actions, children }: { actions: FigureAction[]; children?: ReactNode }) {
  const [status, setStatus] = useState<Record<string, "idle" | "busy" | "done" | "error">>({});

  function flash(key: string, value: "done" | "error") {
    setStatus((prev) => ({ ...prev, [key]: value }));
    window.setTimeout(() => setStatus((prev) => ({ ...prev, [key]: "idle" })), 1800);
  }

  async function run(action: FigureAction) {
    setStatus((prev) => ({ ...prev, [action.key]: "busy" }));
    try {
      await action.onClick();
      flash(action.key, "done");
    } catch {
      flash(action.key, "error");
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {actions.map((action) => {
        const state = status[action.key] ?? "idle";
        const Icon = action.icon;
        return (
          <button
            key={action.key}
            type="button"
            onClick={() => void run(action)}
            disabled={state === "busy"}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-semibold transition disabled:opacity-50 ${
              state === "error"
                ? "border-bad/40 text-bad"
                : state === "done"
                  ? "border-ok/40 text-ok"
                  : "border-line text-muted hover:border-brand/40 hover:text-brand"
            }`}
          >
            {state === "done" ? <CheckCircle2 size={11} /> : <Icon size={11} />}
            {state === "done" ? action.doneLabel : state === "error" ? "Failed" : action.label}
          </button>
        );
      })}
      {children}
    </div>
  );
}

/**
 * Mermaid diagram types, by the keyword that opens the block. Used to recognise
 * a diagram whose fence carries no language tag.
 *
 * The model is asked for ```mermaid and usually complies, but not always — the
 * same question can come back with a bare ``` fence, and then a perfectly good
 * diagram renders as a wall of monospace text. Sniffing the first keyword makes
 * the diagram appear either way, which matters more than the model's fence
 * discipline: the alternative is a feature that works intermittently for
 * reasons the reader cannot see.
 */
const MERMAID_OPENERS =
  /^\s*(?:%%\{[\s\S]*?\}%%\s*)?(flowchart|graph\s+(?:TB|TD|BT|RL|LR)|sequenceDiagram|classDiagram(?:-v2)?|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie(?:\s|$)|mindmap|timeline|quadrantChart|gitGraph|sankey-beta|xychart-beta|block-beta|requirementDiagram|C4Context)\b/i;

/** Language tags that mean "the model did not label this", as opposed to a
 *  genuine code block someone wants to read as code. */
const UNLABELLED_FENCE = /^(|text|txt|plaintext|plain|markdown|md|mmd)$/i;

function classifyFence(language: string, body: string): "mermaid" | "chart" | null {
  const lang = language.trim().toLowerCase();
  if (lang === "chart") return "chart";
  if (lang === "mermaid" || lang === "mmd") return "mermaid";
  // An unlabelled block that opens with a Mermaid keyword is a diagram the
  // model forgot to tag. A ```python or ```sql block is left alone.
  if (UNLABELLED_FENCE.test(lang) && MERMAID_OPENERS.test(body)) return "mermaid";
  return null;
}

function parseSegments(text: string): Segment[] {
  const segments: Segment[] = [];
  // Every fenced block is examined; only diagram/chart blocks are extracted,
  // and anything else is left inside the surrounding markdown so real code
  // blocks still render as code.
  const regex = /```([A-Za-z0-9_+-]*)[ \t]*\r?\n?([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const kind = classifyFence(match[1], match[2]);
    if (!kind) continue;                       // ordinary code block — leave it in the text
    if (match.index > lastIndex) {
      segments.push({ type: "text", content: text.slice(lastIndex, match.index) });
    }
    segments.push({ type: kind, content: match[2].trim() });
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < text.length) {
    segments.push({ type: "text", content: text.slice(lastIndex) });
  }
  return segments;
}

/**
 * Characters that make Mermaid reject an UNQUOTED node label.
 *
 * `(` and `&` are the ones that actually bite in this product: real accounting
 * labels are full of them — "Profit & Loss Account (Page 1)",
 * "Corporation Tax (25 %)" — and each one turns the whole diagram into a parse
 * error, which the renderer then shows as raw code. Quoting the label fixes it.
 *
 * `<` and `>` are deliberately absent: `<br/>` inside a label is a legitimate
 * line break that already works, and quoting is not needed for it.
 */
const LABEL_NEEDS_QUOTING = /[()&:;,%#=|]/;

/** Node shapes, longest delimiter first so `((x))` is not mistaken for `(x)`. */
const NODE_SHAPES: Array<[RegExp, string, string]> = [
  [/([A-Za-z0-9_-]+)\(\(([^()\n]*)\)\)/g, "((", "))"],
  [/([A-Za-z0-9_-]+)\[\[([^[\]\n]*)\]\]/g, "[[", "]]"],
  [/([A-Za-z0-9_-]+)\[\(([^[\]\n]*)\)\]/g, "[(", ")]"],
  [/([A-Za-z0-9_-]+)\[([^[\]\n]*)\]/g, "[", "]"],
  [/([A-Za-z0-9_-]+)\{([^{}\n]*)\}/g, "{", "}"],
];

function quoteNodeLabels(src: string): string {
  let out = src;
  for (const [pattern, open, close] of NODE_SHAPES) {
    out = out.replace(pattern, (whole, id: string, label: string) => {
      const trimmed = label.trim();
      // Already quoted, or nothing that needs it — leave exactly as written.
      if (!trimmed || /^".*"$/.test(trimmed) || !LABEL_NEEDS_QUOTING.test(trimmed)) {
        return whole;
      }
      // A double quote inside the label would close the quoting early; a single
      // quote reads the same to a human and parses.
      return `${id}${open}"${trimmed.replace(/"/g, "'")}"${close}`;
    });
  }
  return out;
}

/**
 * Repair the most common Mermaid mistakes LLMs make, so a small slip doesn't
 * blow up the whole diagram into a syntax error shown as raw code.
 */
function sanitizeMermaid(raw: string): string {
  let c = raw.trim();
  // Strip a stray leading "mermaid" language tag if the model added one.
  c = c.replace(/^mermaid\s+/i, "");
  // Most common error: an edge label written as `-->|Yes|>` (extra `>`) or
  // `-->|Yes|-->` instead of the valid `-->|Yes|`.
  c = c.replace(/\|\s*>/g, "|");
  // Curly/smart quotes inside labels break the parser — normalise them.
  c = c.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  // Non-breaking and narrow spaces come back from the model inside figures
  // ("25 %", "1 605 000") and are not valid label characters.
  c = c.replace(/[\u00a0\u202f\u2007\u2009]/g, " ");
  // Quote labels containing brackets, ampersands and the like. Only applied to
  // node/edge syntax, so `flowchart TD` and arrows are untouched.
  c = quoteNodeLabels(c);
  return c;
}

function MermaidDiagram({ code }: { code: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Dynamic import so mermaid (which touches the DOM) never runs on the server.
        const mermaid = (await import("mermaid")).default;
        mermaid.initialize({
          startOnLoad: false,
          theme: "default",
          securityLevel: "strict",
          // Don't let mermaid inject its own "bomb" error graphic into the page
          // when a diagram is malformed — we handle failures ourselves below.
          suppressErrorRendering: true,
        });
        const id = `kriton-mermaid-${Math.random().toString(36).slice(2)}`;
        const { svg } = await mermaid.render(id, sanitizeMermaid(code));
        if (!cancelled && ref.current) ref.current.innerHTML = svg;
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [code]);

  if (failed) {
    // If the model produced invalid Mermaid, fall back to showing the raw code
    // rather than a blank space.
    return (
      <pre className="my-4 overflow-x-auto rounded-xl border border-line bg-soft p-4 text-xs leading-5 text-ink">
        {code}
      </pre>
    );
  }

  // Rasterized from the live SVG rather than re-rendered, so the exported image
  // is exactly the diagram on screen.
  async function diagramPng(): Promise<Blob> {
    const svg = ref.current?.querySelector("svg");
    if (!svg) throw new Error("Diagram is not ready yet");
    return await svgElementToPngBlob(svg as SVGSVGElement);
  }

  return (
    <figure className="my-4">
      <div ref={ref} className="flex justify-center overflow-x-auto" />
      <figcaption className="mt-2 flex justify-end">
        <FigureToolbar
          actions={[
            {
              key: "copy-image",
              label: "Copy image",
              doneLabel: "Copied",
              icon: Copy,
              onClick: async () => writeImageToClipboard(await diagramPng()),
            },
            {
              key: "download",
              label: "Download",
              doneLabel: "Downloaded",
              icon: Download,
              onClick: async () => downloadBlob(await diagramPng(), safeDownloadName("kriton-diagram", "png")),
            },
          ]}
        />
      </figcaption>
    </figure>
  );
}

// ── Data charts (Apache ECharts) ────────────────────────────────────────────
// The model emits a ```chart block containing a SIMPLE JSON spec (just data),
// not raw ECharts options — that keeps the model's job easy and reliable. This
// component maps the spec deterministically onto an ECharts option, so the
// chart always renders correctly from whatever data was provided.
export type ChartSpec = {
  type?: "bar" | "line" | "area" | "waterfall" | "pie" | "sankey" | "scatter" | "radar" | "heatmap" | "candlestick";
  title?: string;
  categories?: string[];
  /** Bar charts only: stacks the series when they are parts of one total. */
  stacked?: boolean;
  // `data` carries the y-values for bar/line/radar; `points` carries the
  // [x, y] pairs for scatter. A series uses one or the other, never both.
  series?: { name?: string; data?: number[]; points?: [number, number][] }[];
  data?: { name: string; value: number }[];
  nodes?: { name: string }[];
  links?: { source: string; target: string; value: number }[];
  // Scatter axis captions — the two measures being correlated.
  xName?: string;
  yName?: string;
  /** Radar spokes. `max` bounds each axis so profiles stay comparable. */
  indicators?: { name: string; max?: number }[];
  // Heatmap: `categories` is the x axis, `yCategories` the y axis, and each
  // cell is [xIndex, yIndex, value] — indices into those two arrays.
  yCategories?: string[];
  cells?: [number, number, number][];
  /** Candlestick rows, aligned to `categories`: [open, close, low, high]. */
  ohlc?: [number, number, number, number][];
};

// Theme-tinted palette so charts sit consistently in the answer card in both
// light and dark mode — read live via cssVar() since ECharts can't consume
// var(--x) directly.
function chartPalette(): string[] {
  return [
    cssVar("--brand", "#16799a"),
    cssVar("--gold", "#f3c437"),
    cssVar("--ok", "#31a06a"),
    cssVar("--bad", "#e2725b"),
    cssVar("--info", "#0ea5b7"),
    cssVar("--brand-2", "#7b61ff"),
    cssVar("--warn", "#e18b2b"),
  ];
}

/** Five times the smallest of ECharts' own nice steps (1, 2, 3, 5 or 10 × a
 *  power of ten) that is at least value/5 — a spoke maximum that splits into
 *  five readable ticks. */
function niceRadarMax(value: number): number {
  if (!(value > 0)) return 1;
  const raw = value / 5;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 3, 5, 10].map((f) => f * power).find((candidate) => candidate >= raw) ?? 10 * power;
  return Number((step * 5).toPrecision(12));
}

export function buildChartOption(spec: ChartSpec): Record<string, unknown> {
  const ink = cssVar("--ink", "#17211f");
  const muted = cssVar("--muted", "#667673");
  const line = cssVar("--line", "#eef3f2");
  const title = spec.title
    ? { text: spec.title, left: "center", textStyle: { fontSize: 14, fontWeight: 600, color: ink } }
    : undefined;
  const color = chartPalette();

  if (spec.type === "pie") {
    return {
      color,
      title,
      tooltip: { trigger: "item" },
      legend: { bottom: 0, textStyle: { color: muted } },
      series: [
        {
          type: "pie",
          // A full pie, not a ring: a requested pie chart was drawn as a donut (18 Nov 2026).
          radius: ["0%", "62%"],
          center: ["50%", "46%"],
          data: spec.data ?? [],
          // Each slice states its share: a revenue-share chart showed only
          // "Q1".."Q4", so the 21% / 23% / 25% / 31% could not be read off it.
          label: { color: ink, formatter: (p: { name: string; percent: number }) => `${p.name}: ${p.percent.toFixed(2)}%` },
        },
      ],
    };
  }

  if (spec.type === "sankey") {
    return {
      color,
      title,
      tooltip: { trigger: "item", triggerOn: "mousemove" },
      series: [
        {
          type: "sankey",
          data: spec.nodes ?? [],
          links: spec.links ?? [],
          emphasis: { focus: "adjacency" },
          label: { color: ink },
        },
      ],
    };
  }

  if (spec.type === "scatter") {
    return {
      color,
      title,
      tooltip: { trigger: "item" },
      legend: { bottom: 0, textStyle: { color: muted } },
      grid: { left: 8, right: 24, top: title ? 48 : 24, bottom: 56, containLabel: true },
      // Both axes are numeric here — a scatter plots one measure against
      // another, so neither side is a category list.
      xAxis: {
        type: "value",
        // Keep close numeric X values (such as 2021–2025) readable.
        // ECharts otherwise includes zero and compresses the points.
        scale: true,
        name: spec.xName,
        nameLocation: "middle",
        nameGap: 30,
        nameTextStyle: { color: muted },
        axisLabel: { color: muted },
        splitLine: { lineStyle: { color: line } },
      },
      yAxis: {
        type: "value",
        name: spec.yName,
        nameTextStyle: { color: muted },
        axisLabel: { color: muted },
        splitLine: { lineStyle: { color: line } },
      },
      series: (spec.series ?? []).map((s) => ({
        name: s.name,
        type: "scatter",
        data: s.points ?? [],
        symbolSize: 12,
      })),
    };
  }

  if (spec.type === "radar") {
    return {
      color,
      title,
      tooltip: { trigger: "item" },
      legend: { bottom: 0, textStyle: { color: muted } },
      radar: {
        // ECharts shares one split count across the spokes; a maximum like 18
        // or 2.2 does not divide into readable ticks and it warns on every
        // resize. Each maximum is rounded up to five "nice" steps.
        indicator: (spec.indicators ?? []).map((i, index) => ({
          name: i.name,
          max: niceRadarMax(Math.max(i.max ?? 0, ...(spec.series ?? []).map((s) => Number(s.data?.[index] ?? 0)))),
        })),
        axisName: { color: muted },
        axisLine: { lineStyle: { color: line } },
        splitLine: { lineStyle: { color: line } },
        // The default alternating grey bands fight the answer card's own
        // background, so the web is drawn on the card instead.
        splitArea: { show: false },
      },
      series: [
        {
          type: "radar",
          data: (spec.series ?? []).map((s) => ({ name: s.name, value: s.data ?? [] })),
          areaStyle: { opacity: 0.15 },
        },
      ],
    };
  }

  if (spec.type === "heatmap") {
    const values = (spec.cells ?? []).map((c) => c[2]);
    return {
      title,
      tooltip: { position: "top" },
      grid: { left: 8, right: 24, top: title ? 56 : 32, bottom: 76, containLabel: true },
      xAxis: { type: "category", data: spec.categories ?? [], axisLabel: { color: muted } },
      yAxis: { type: "category", data: spec.yCategories ?? [], axisLabel: { color: muted } },
      visualMap: {
        min: values.length ? Math.min(...values) : 0,
        max: values.length ? Math.max(...values) : 1,
        calculable: true,
        orient: "horizontal",
        left: "center",
        bottom: 0,
        textStyle: { color: muted },
        // Ramp from the card's own background to the brand colour, so the
        // scale reads as part of the answer rather than a stock rainbow.
        inRange: { color: [cssVar("--panel", "#ffffff"), cssVar("--brand", "#16799a")] },
      },
      series: [{ type: "heatmap", data: spec.cells ?? [] }],
    };
  }

  if (spec.type === "candlestick") {
    return {
      title,
      tooltip: { trigger: "axis", axisPointer: { type: "cross" } },
      grid: { left: 8, right: 24, top: title ? 48 : 24, bottom: 48, containLabel: true },
      xAxis: { type: "category", data: spec.categories ?? [], axisLabel: { color: muted } },
      yAxis: {
        type: "value",
        // Price series rarely start near zero — let the axis frame the range
        // actually traded rather than squashing every candle at the top.
        scale: true,
        axisLabel: { color: muted },
        splitLine: { lineStyle: { color: line } },
      },
      series: [
        {
          type: "candlestick",
          data: spec.ohlc ?? [],
          itemStyle: {
            color: cssVar("--ok", "#31a06a"),
            color0: cssVar("--bad", "#e2725b"),
            borderColor: cssVar("--ok", "#31a06a"),
            borderColor0: cssVar("--bad", "#e2725b"),
          },
        },
      ],
    };
  }

  if (spec.type === "waterfall") {
    // series[0].data: the starting amount, then signed changes; a final value
    // equal to the running total is drawn as a total bar from zero. Explicit
    // endpoints also handle negative balances and changes crossing zero.
    const values = spec.series?.[0]?.data ?? [];
    const up = cssVar("--ok", "#31a06a");
    const down = cssVar("--bad", "#e2725b");
    const total = cssVar("--brand", "#16799a");
    return {
      color,
      title,
      tooltip: {
        trigger: "axis",
        formatter: (items: { dataIndex: number }[]) => {
          const index = items?.[0]?.dataIndex ?? 0;
          return `${spec.categories?.[index] ?? ""}: ${values[index]}`;
        },
      },
      grid: { left: 8, right: 24, top: title ? 48 : 24, bottom: 32, containLabel: true },
      xAxis: { type: "category", data: spec.categories ?? [], axisLabel: { color: muted, interval: 0 } },
      yAxis: { type: "value", axisLabel: { color: muted }, splitLine: { lineStyle: { color: line } } },
      series: [{ ...waterfallSeries(values, { up, down, total, ink }), name: spec.series?.[0]?.name }],
    };
  }

  // bar / line / area (default)
  const isArea = spec.type === "area";
  const isLine = spec.type === "line" || isArea;
  const isStacked = !isLine && !!spec.stacked;
  const categoryCount = spec.categories?.length ?? 0;
  return {
    color,
    title,
    tooltip: { trigger: "axis" },
    legend: { bottom: 0, textStyle: { color: muted } },
    // containLabel keeps rotated axis labels and the y-axis inside the box.
    grid: { left: 8, right: 24, top: title ? 48 : 24, bottom: 48, containLabel: true },
    xAxis: {
      type: "category",
      data: spec.categories ?? [],
      axisLabel: {
        color: muted,
        interval: 0, // show every label, don't silently drop crowded ones
        // Rotate labels when there are several categories (e.g. many states)
        // so long names stay readable instead of overlapping.
        rotate: categoryCount > 4 ? 35 : 0,
        hideOverlap: false,
      },
      axisTick: { alignWithLabel: true },
    },
    yAxis: {
      type: "value",
      axisLabel: { color: muted },
      splitLine: { lineStyle: { color: line } },
    },
    series: (spec.series ?? []).map((s) => ({
      name: s.name,
      type: isLine ? "line" : "bar",
      data: s.data ?? [],
      smooth: isLine,
      barMaxWidth: 54,
      ...(isStacked ? { stack: "total" } : {}),
      // Print the value on each bar so amounts are readable at a glance.
      // Stacked bars are the exception: a top label would sit on the segment
      // above it, and an inside one is unreadable on the lighter palette
      // entries — the tooltip carries the numbers there instead.
      label:
        isLine || isStacked
          ? undefined
          : {
              show: true, position: "top", color: ink, fontSize: 11,
              // 3,100, not 3100: the axis already uses thousands separators.
              formatter: (p: { value: unknown }) =>
                Number.isFinite(Number(p.value))
                  ? Number(p.value).toLocaleString("en-US", { maximumFractionDigits: 2 }) : String(p.value ?? ""),
            },
      ...(isLine ? { symbolSize: 7, lineStyle: { width: 3 } } : {}),
      ...(isArea ? { areaStyle: { opacity: 0.25 } } : {}),
    })),
  };
}

// A chart block is "empty" when the model emitted the right shape but no actual
// numbers to plot (its data-honesty guardrail: it won't invent figures). Rather
// than render a blank ECharts frame — which just looks broken — we detect that
// and show a short, clear note instead.
function isChartEmpty(spec: ChartSpec): boolean {
  if (spec.type === "pie") return !(spec.data && spec.data.length > 0);
  if (spec.type === "sankey") return !(spec.links && spec.links.length > 0);
  if (spec.type === "scatter") {
    return !spec.series?.some((s) => s.points && s.points.length > 0);
  }
  if (spec.type === "radar") {
    // A radar needs both the spokes and at least one profile plotted on them.
    const hasSpokes = !!spec.indicators?.length;
    return !(hasSpokes && spec.series?.some((s) => s.data && s.data.length > 0));
  }
  if (spec.type === "heatmap") return !(spec.cells && spec.cells.length > 0);
  if (spec.type === "candlestick") return !(spec.ohlc && spec.ohlc.length > 0);
  const hasCategories = !!(spec.categories && spec.categories.length > 0);
  const hasSeriesData = !!(spec.series && spec.series.some((s) => s.data && s.data.length > 0));
  return !(hasCategories && hasSeriesData);
}

/** The chart's own numbers as table rows (header first) — the data behind
 * "View as table" and "Copy table". Derived from the same spec the chart is
 * drawn from, so the table can never disagree with the picture. */
function chartSpecToRows(spec: ChartSpec): string[][] {
  // Accepts undefined so a ragged series (fewer points than categories)
  // exports as a blank cell rather than "undefined".
  const num = (v?: number) => (typeof v === "number" && Number.isFinite(v) ? String(v) : "");

  if (spec.type === "pie") {
    return [["Name", "Value"], ...(spec.data ?? []).map((d) => [d.name, num(d.value)])];
  }
  if (spec.type === "sankey") {
    return [
      ["Source", "Target", "Value"],
      ...(spec.links ?? []).map((l) => [l.source, l.target, num(l.value)]),
    ];
  }
  if (spec.type === "scatter") {
    // One row per point, tagged with its series, so a multi-series scatter
    // still pastes into a spreadsheet as a single flat table.
    return [
      [spec.xName || "X", spec.yName || "Y", "Series"],
      ...(spec.series ?? []).flatMap((s, i) =>
        (s.points ?? []).map((p) => [num(p[0]), num(p[1]), s.name || `Series ${i + 1}`]),
      ),
    ];
  }
  if (spec.type === "radar") {
    const spokes = spec.indicators ?? [];
    const profiles = spec.series ?? [];
    return [
      ["Indicator", ...profiles.map((s, i) => s.name || `Series ${i + 1}`)],
      ...spokes.map((spoke, row) => [spoke.name, ...profiles.map((s) => num(s.data?.[row]))]),
    ];
  }
  if (spec.type === "heatmap") {
    const xs = spec.categories ?? [];
    const ys = spec.yCategories ?? [];
    // Re-grid the sparse [x, y, value] cells into the matrix the chart shows;
    // any cell the model omitted exports blank rather than zero.
    const byIndex = new Map((spec.cells ?? []).map((c) => [`${c[0]}:${c[1]}`, c[2]]));
    return [
      ["", ...xs],
      ...ys.map((y, yi) => [y, ...xs.map((_, xi) => num(byIndex.get(`${xi}:${yi}`)))]),
    ];
  }
  if (spec.type === "candlestick") {
    return [
      ["Period", "Open", "Close", "Low", "High"],
      ...(spec.categories ?? []).map((c, i) => {
        const row = spec.ohlc?.[i];
        return [c, num(row?.[0]), num(row?.[1]), num(row?.[2]), num(row?.[3])];
      }),
    ];
  }
  const series = spec.series ?? [];
  const categories = spec.categories ?? [];
  return [
    ["Category", ...series.map((s, i) => s.name || `Series ${i + 1}`)],
    ...categories.map((c, row) => [c, ...series.map((s) => num(s.data?.[row]))]),
  ];
}

function ChartRenderer({ code }: { code: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [showTable, setShowTable] = useState(false);

  let spec: ChartSpec | null = null;
  try {
    spec = JSON.parse(code) as ChartSpec;
  } catch {
    spec = null;
  }

  // Invalid JSON or missing type → show the raw block rather than a blank space.
  if (!spec || !spec.type) {
    return (
      <pre className="my-4 overflow-x-auto rounded-xl border border-line bg-soft p-4 text-xs leading-5 text-ink">
        {code}
      </pre>
    );
  }

  // Right shape but no numbers to plot → a clear note beats a blank chart frame.
  if (isChartEmpty(spec)) {
    return (
      <div className="my-4 rounded-xl border border-dashed border-line bg-soft p-4 text-xs leading-5 text-muted">
        No numeric data was available to plot this chart. Provide the figures
        (e.g. “State A 120, State B 90, State C 60”) and it will render as a chart.
      </div>
    );
  }

  const rows = chartSpecToRows(spec);
  const title = spec.title || "kriton-chart";

  // Rasterized from the canvas ECharts actually drew, so the export is exactly
  // what is on screen. next/dynamic does not forward refs, so the instance is
  // reached through the DOM rather than through a component ref.
  async function chartPng(): Promise<Blob> {
    const canvas = containerRef.current?.querySelector("canvas");
    if (!canvas) throw new Error("Chart is not ready yet");
    return await canvasElementToPngBlob(canvas as HTMLCanvasElement, cssVar("--panel", "#ffffff"));
  }

  return (
    <figure className="my-4 rounded-xl border border-line bg-panel p-3">
      <div ref={containerRef}>
        <ReactECharts option={buildChartOption(spec)} style={{ height: 380, width: "100%" }} notMerge />
      </div>

      {showTable && (
        <div className="mt-3 overflow-x-auto rounded-lg border border-line">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-soft">
              <tr>
                {rows[0].map((cell, i) => (
                  <th key={i} className="border-b border-line px-3 py-2 font-semibold text-ink">
                    {cell}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(1).map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c} className="border-b border-line px-3 py-2 align-top text-ink last:border-b-0">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <figcaption className="mt-2 flex justify-end">
        <FigureToolbar
          actions={[
            {
              key: "copy-image",
              label: "Copy image",
              doneLabel: "Copied",
              icon: Copy,
              onClick: async () => writeImageToClipboard(await chartPng()),
            },
            {
              key: "download",
              label: "Download",
              doneLabel: "Downloaded",
              icon: Download,
              onClick: async () => downloadBlob(await chartPng(), safeDownloadName(title, "png")),
            },
            {
              key: "copy-table",
              label: "Copy table",
              doneLabel: "Copied",
              icon: Table2,
              // TSV, not CSV: spreadsheets split TSV into cells straight off the
              // clipboard with no import dialog.
              onClick: async () => writeTextToClipboard(tableRowsToTsv(rows)),
            },
          ]}
        >
          <button
            type="button"
            onClick={() => setShowTable((v) => !v)}
            aria-expanded={showTable}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2 py-1 text-[11px] font-semibold text-muted transition hover:border-brand/40 hover:text-brand"
          >
            <Table2 size={11} />
            {showTable ? "Hide table" : "View as table"}
          </button>
        </FigureToolbar>
      </figcaption>
    </figure>
  );
}

/** A table inside the answer prose — the rate/comparison tables Kriton writes
 * into its narrative, which are the ones a user most often wants in a
 * spreadsheet. Distinct from a chart's "Copy table", which reads the chart
 * spec; here the rendered DOM IS the source, so every column comes across
 * exactly as displayed. */
function MarkdownTable(props: ComponentPropsWithoutRef<"table">) {
  const ref = useRef<HTMLTableElement>(null);

  return (
    <div className="my-3">
      <div className="overflow-x-auto">
        <table ref={ref} className="w-full border-collapse text-left text-sm leading-6" {...props} />
      </div>
      <div className="mt-1.5 flex justify-end">
        <FigureToolbar
          actions={[
            {
              key: "copy-table",
              label: "Copy table",
              doneLabel: "Copied",
              icon: Table2,
              onClick: async () => {
                if (!ref.current) throw new Error("Table is not ready yet");
                await writeTextToClipboard(tableRowsToTsv(tableElementToRows(ref.current)));
              },
            },
          ]}
        />
      </div>
    </div>
  );
}

/** A cell that is a figure — "£125,000.00", "(4,200)", "1.88:1", "12.5%" —
 * possibly bold, rather than words. */
const FIGURE_CELL = /^[\s(+\-−–]*(?:[£$€₹]|Rs\.?|INR|USD|GBP|EUR)?\s?[\d.,]+(?:\s?(?:%|:1|x|×|cr|lakh|k|m|bn))?[)\s]*$/i;
export function isFigureCell(children: unknown): boolean {
  const text = (node: unknown): string =>
    typeof node === "string" || typeof node === "number"
      ? String(node)
      : Array.isArray(node)
        ? node.map(text).join("")
        : node && typeof node === "object" && "props" in node
          ? text((node as { props?: { children?: unknown } }).props?.children)
          : "";
  const value = text(children).trim();
  return value.length > 0 && value.length <= 32 && FIGURE_CELL.test(value);
}

// Markdown element styling — theme-tokenized so it stays legible in dark mode
// (the container it sits in, e.g. Ask Kriton's response card, is theme-aware
// and goes dark — hardcoded dark-mode-unaware text here used to render
// dark-on-dark).
// Typography follows the ChatGPT / Claude reading scale: 16px body on a 28px
// line, headings stepping 22/20/18/16px with more space above than below,
// muted list markers, tables ruled horizontally only, and code at 0.875em so
// it sits in the text rather than shrinking below it.
const mdComponents = {
  p: (props: ComponentPropsWithoutRef<"p">) => <p className="mb-4 last:mb-0" {...props} />,
  ul: (props: ComponentPropsWithoutRef<"ul">) => (
    <ul className="mb-4 list-disc space-y-1.5 pl-6 marker:text-muted last:mb-0" {...props} />
  ),
  ol: (props: ComponentPropsWithoutRef<"ol">) => (
    <ol className="mb-4 list-decimal space-y-1.5 pl-6 marker:text-muted last:mb-0" {...props} />
  ),
  // Nested lists sit tight under their parent item instead of adding a gap.
  li: (props: ComponentPropsWithoutRef<"li">) => (
    <li className="pl-1 [&>ol]:mb-0 [&>ol]:mt-1.5 [&>p]:mb-2 [&>ul]:mb-0 [&>ul]:mt-1.5" {...props} />
  ),
  strong: (props: ComponentPropsWithoutRef<"strong">) => <strong className="font-semibold text-ink" {...props} />,
  a: (props: ComponentPropsWithoutRef<"a">) => (
    <a className="text-brand underline underline-offset-2" target="_blank" rel="noreferrer" {...props} />
  ),
  blockquote: (props: ComponentPropsWithoutRef<"blockquote">) => (
    <blockquote className="my-4 border-l-4 border-line pl-4 text-muted [&>p]:mb-2" {...props} />
  ),
  hr: (props: ComponentPropsWithoutRef<"hr">) => <hr className="my-6 border-line" {...props} />,
  table: (props: ComponentPropsWithoutRef<"table">) => <MarkdownTable {...props} />,
  thead: (props: ComponentPropsWithoutRef<"thead">) => <thead {...props} />,
  // A narrow column broke figures and words mid-way ("£1,25" / "0,000",
  // "Liabilit" / "ies"): figures stay on one line, words wrap only at spaces
  // where they can, and the table scrolls sideways when it is too wide.
  th: (props: ComponentPropsWithoutRef<"th">) => (
    <th className="min-w-[6rem] border-b-2 border-line px-3 py-2 text-left font-semibold text-ink [overflow-wrap:normal] [word-break:normal]" {...props} />
  ),
  td: (props: ComponentPropsWithoutRef<"td">) => (
    <td
      className={`border-b border-line px-3 py-2 align-top text-ink [overflow-wrap:normal] [word-break:normal] ${
        isFigureCell(props.children) ? "whitespace-nowrap tabular-nums" : "min-w-[6rem]"
      }`}
      {...props}
    />
  ),
  pre: (props: ComponentPropsWithoutRef<"pre">) => (
    <pre
      className="my-4 overflow-x-auto rounded-xl bg-soft p-4 text-[13px] leading-6 [&>code]:bg-transparent [&>code]:p-0 [&>code]:text-[13px]"
      {...props}
    />
  ),
  code: (props: ComponentPropsWithoutRef<"code">) => (
    <code className="rounded bg-soft px-1.5 py-0.5 font-mono text-[0.875em] text-ink" {...props} />
  ),
  h1: (props: ComponentPropsWithoutRef<"h1">) => <h2 className="mb-3 mt-8 text-[22px] leading-8 font-semibold text-ink first:mt-0" {...props} />,
  h2: (props: ComponentPropsWithoutRef<"h2">) => <h3 className="mb-3 mt-7 text-xl leading-7 font-semibold text-ink first:mt-0" {...props} />,
  h3: (props: ComponentPropsWithoutRef<"h3">) => <h4 className="mb-2 mt-6 text-lg leading-7 font-semibold text-ink first:mt-0" {...props} />,
  h4: (props: ComponentPropsWithoutRef<"h4">) => <h5 className="mb-2 mt-5 text-base leading-7 font-semibold text-ink first:mt-0" {...props} />,
};

// The backend's unit codes ("currency/month") are not reader-facing text.
const CALCULATION_UNIT_LABELS: Record<string, string> = {
  "currency/month": "per month",
  "currency/year": "per year",
  percent: "%",
  currency: "",
  number: "",
};

function formatCalculationValue(value: string): string {
  const parsed = Number(value);
  return Number.isFinite(parsed) && value.trim() !== ""
    ? parsed.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: value.includes(".") ? 2 : 0 })
    : value;
}

function VerifiedCalculation({ result }: { result: CalculationResult }) {
  const unit = CALCULATION_UNIT_LABELS[result.output_unit] ?? result.output_unit;
  return (
    <section className="my-4 rounded-xl border border-brand/25 bg-brand/5 p-4">
      <div className="flex items-center gap-2 text-xs font-semibold text-brand">
        <CheckCircle2 size={14} /> Verified calculation
      </div>
      <div className="mt-2 text-xl font-bold text-ink">
        {formatCalculationValue(result.output_value)}
        {unit && <span className="ml-1 text-sm font-medium text-muted">{unit}</span>}
      </div>
    </section>
  );
}

function verifiedChartCode(chart: VerifiedChartSpec): string {
  return JSON.stringify({
    type: chart.type === "kpi" ? "bar" : chart.type,
    title: chart.title,
    categories: chart.categories,
    series: chart.series.map((series) => ({
      name: series.name,
      data: series.values.map((value) => Number(value)),
    })),
  });
}

export function AnswerRenderer({
  text,
  className,
  visualization,
  secondaryVisualizations,
  calculationResult,
  verifiedCharts = [],
}: {
  text: string;
  className?: string;
  /** Deterministic, evidence-backed visual from the response's top-level
   * `visualization` field. */
  visualization?: VisualizationSpec | null;
  /** Complementary visuals (spec §17) — a different lens on the SAME
   * evidence as `visualization`, rendered after it. */
  secondaryVisualizations?: VisualizationSpec[] | null;
  /** Verified single-operation calculation carried on the composed answer. */
  calculationResult?: CalculationResult | null;
  verifiedCharts?: VerifiedChartSpec[];
}) {
  const segments = parseSegments(text);
  return (
    <div className={`kriton-answer min-w-0 text-base leading-7 text-ink [overflow-wrap:anywhere] ${className ?? ""}`}>
      {segments.map((seg, i) =>
        seg.type === "mermaid" ? (
          <MermaidDiagram key={i} code={seg.content} />
        ) : seg.type === "chart" ? (
          <ChartRenderer key={i} code={seg.content} />
        ) : (
          <ReactMarkdown
            key={i}
            // A single "$" is always a currency sign in a finance answer ("$480,000 is
            // **$288,000**" rendered as a broken formula); maths uses $$…$$ or \(…\).
            remarkPlugins={[remarkGfm, remarkAnswerLineBreaks, [remarkMath, { singleDollarTextMath: false }], normaliseMathUnicode]}
            rehypePlugins={[rehypeKatex, restoreRupeeInFormulas]}
            components={mdComponents}
          >
            {normaliseMarkdownTables(stripInlineRefs(normaliseLatexDelimiters(indianiseRupeeAmounts(seg.content))))}
          </ReactMarkdown>
        ),
      )}
      {visualization && <VisualizationRenderer viz={visualization} />}
      {secondaryVisualizations?.map((viz) => <VisualizationRenderer key={viz.id} viz={viz} />)}
      {calculationResult && <VerifiedCalculation result={calculationResult} />}
      {verifiedCharts.filter((chart) => chart.type !== "kpi" &&
        !(chart.calculation_id === "live_observations" && segments.some((segment) => segment.type === "chart"))).map((chart) => (
        <div key={chart.chart_id}>
          <div className="mb-[-0.5rem] text-[11px] font-semibold text-brand">Verified data</div>
          <ChartRenderer code={verifiedChartCode(chart)} />
        </div>
      ))}
    </div>
  );
}
