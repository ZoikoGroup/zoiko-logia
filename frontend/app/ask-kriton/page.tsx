"use client";

import "./kriton-reference.css";

import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  BookOpen,
  Bookmark,
  BriefcaseBusiness,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Loader2,
  ExternalLink,
  FileText,
  FolderKanban,
  MessageSquare,
  History,
  Lightbulb,
  PenLine,
  RefreshCw,
  Share2,
  Sparkles,
  X,
} from "lucide-react";
import { AnswerRenderer } from "@/components/AnswerRenderer";
import { AnswerFeedback } from "@/components/ask-kriton/AnswerFeedback";
import { conversationHistory, followUpContext, splitQuestions, usesAttachedFile } from "@/lib/kriton-conversation";
import {
  askKritonStream,
  createSavedAnswer,
  downloadKritonArtifact,
  getAuthToken,
  getMySettings,
  listKritonAttachments,
  listKritonChats,
  saveKritonChat,
  deleteKritonChat,
  listEngagements,
  createEngagement,
  ApiError,
  type AskKritonResponse,
  type SourceCitation,
  type TaskType,
  type WorkspaceDocument,
  type Engagement,
} from "@/lib/api";
import { stateForError, stateForResult, suppliedAnswerLabel, verificationSummary, verifiedLabel, visibleAnswerLimitations } from "@/lib/answer-state";
import {
  answerBodyOnly,
  downloadTextFile,
  safeDownloadName,
  writeTextToClipboard,
} from "@/lib/presentation";
import { getFollowUpSuggestions } from "@/lib/follow-up-suggestions";
import { openClarification } from "@/lib/clarification-reply";
import { uniqueCitations } from "@/lib/unique-citations";
import { ThinkingIndicator } from "@/components/ask-kriton/ThinkingIndicator";
import { DesktopSidebar, MobileDrawer } from "@/components/ask-kriton/Sidebar";
import { Composer, attachmentFromDocument, type AttachmentState } from "@/components/ask-kriton/Composer";
import { ExploreFurther } from "@/components/ask-kriton/ExploreFurther";
import { ChartOfferPrompt } from "@/components/ask-kriton/ChartOfferPrompt";
import { useConversationScroll } from "@/hooks/useConversationScroll";
import { useAuth } from "@/hooks/useAuth";
import {
  chatIdFromUrl,
  chatUrl,
  loadConversations,
  loadFullConversations,
  mergeConversations,
  persistConversations,
  sortConversations,
  type Conversation,
  type Turn,
  type TurnAttachment,
} from "@/lib/ask-kriton-storage";

const QUICK_MODES = [
  { label: "Source check", icon: BookOpen, prompt: "Review this question with eligible source grounding: " },
  { label: "Learn", icon: Lightbulb, prompt: "Explain this as a learning note without giving regulated advice: " },
  { label: "Write", icon: PenLine, prompt: "Draft a professional, source-aware explanation for: " },
  { label: "Workflow", icon: BriefcaseBusiness, prompt: "Turn this into a practical accounting workflow: " },
  { label: "Kriton's choice", icon: Sparkles, prompt: "" },
];

const TASK_TYPES: Array<{ value: TaskType; label: string }> = [
  { value: "general_question", label: "General question" },
  { value: "policy_research", label: "Policy research" },
  { value: "document_evidence_extraction", label: "Document extraction" },
  { value: "reconciliation", label: "Reconciliation" },
];

const ROUTE_LABELS: Record<string, string> = {
  // LLM is deliberately absent; the per-turn label below uses actual citation
  // and visualization state instead of asserting provenance from route alone.
  REFUSAL: "Refused — policy blocked",
  CLARIFICATION: "Clarification required",
  HUMAN_REVIEW: "Escalated for human review",
  SECURITY_INCIDENT: "Security incident — blocked",
  REJECTED: "Rejected — invalid request",
};

const OUTCOME_STYLES: Record<string, { label: string; dot: string; text: string }> = {
  answered: { label: "Answered", dot: "bg-ok", text: "text-ok" },
  unavailable: { label: "Not answered", dot: "bg-warn", text: "text-warn" },
  clarification_required: { label: "Clarification needed", dot: "bg-info", text: "text-info" },
  acknowledged: { label: "Noted", dot: "bg-ok", text: "text-ok" },
  escalated: { label: "Review pending", dot: "bg-warn", text: "text-warn" },
  limited_response: { label: "Limited", dot: "bg-warn", text: "text-warn" },
  refused: { label: "Refused", dot: "bg-bad", text: "text-bad" },
  rejected: { label: "Blocked", dot: "bg-bad", text: "text-bad" },
};

function genId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function timestamp(): number {
  return Date.now();
}

/**
 * Keep externally linked citations and uploaded-document evidence visible
 * and verifiable in Kriton's source popup.
 */
function KritonPanel({
  title,
  description,
  onClose,
  children,
}: {
  title: string;
  description: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="absolute inset-0 z-30 flex items-start justify-center bg-ink/20 px-4 pb-4 pt-20 backdrop-blur-sm" onClick={onClose}>
      {/* The panel never runs past the page's bottom edge (the page clips it),
          and its body is the one scroll area: a list scrolling inside it hid
          its last rows below the body's edge. */}
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-full w-full max-w-2xl flex-col rounded-2xl border border-line bg-panel p-5 shadow-2xl"
      >
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-line pb-4">
          <div>
            <h2 className="text-lg font-bold text-ink">{title}</h2>
            <p className="mt-1 text-sm text-muted">{description}</p>
          </div>
          <button type="button" onClick={onClose} aria-label={`Close ${title}`} className="rounded-lg p-2 text-muted hover:bg-soft hover:text-ink">
            <X size={17} />
          </button>
        </div>
        <div data-panel-body className="min-h-0 flex-1 overflow-y-auto overscroll-contain pt-4">{children}</div>
      </section>
    </div>
  );
}

function externalSourceUrl(rawUrl?: string | null): string | null {
  if (!rawUrl) return null;
  try {
    const url = new URL(rawUrl);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

function SourceButton({ citation }: { citation: SourceCitation }) {
  const href = externalSourceUrl(citation.url);
  const content = (
    <>
      <BookOpen size={13} className="mt-0.5 shrink-0 text-brand" />
      <span className="min-w-0 flex-1 truncate">{citation.title || "Untitled source"}</span>
      {href && <ExternalLink size={12} className="mt-0.5 shrink-0 opacity-70 group-hover:opacity-100" />}
    </>
  );

  if (!href) {
    return (
      <div
        className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left text-xs leading-5 text-muted"
        title="No external link is available for this source"
      >
        {content}
      </div>
    );
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="group flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left text-xs leading-5 text-muted hover:bg-soft hover:text-brand"
    >
      {content}
    </a>
  );
}

/** A whole thread as one markdown transcript — every question with its answer,
 * in order. Turns that never produced an answer (refused, escalated, still
 * loading, errored) are kept and labelled rather than dropped: a transcript
 * that silently omits them would misrepresent the conversation. */
function conversationAsMarkdown(conversation: Conversation) {
  const parts = [`# ${conversation.title}`, ""];
  for (const turn of conversation.turns) {
    parts.push(`## ${turn.submittedQuery.trim()}`, "");
    if (turn.result?.answer) {
      parts.push(answerBodyOnly(turn.result.answer.text), "");
      const citations = turn.result.answer.citations;
      if (citations.length) {
        parts.push("**Sources**", "");
        parts.push(...citations.map((c) => `- ${c.ref_id}: ${c.title}${c.url ? ` — ${c.url}` : ""}`), "");
      }
    } else if (turn.error) {
      parts.push(`_No response — ${turn.error}_`, "");
    } else if (turn.loading) {
      parts.push("_Still awaiting a response._", "");
    } else {
      const action = turn.result?.next_action?.message;
      parts.push(`_No answer composed (${turn.result?.outcome ?? "unknown outcome"})._`, "");
      if (action) parts.push(`> ${action}`, "");
    }
  }
  return parts.join("\n");
}

// Familiar assistant-style action row: lightweight controls immediately
// below the response, with one unambiguous copy action.
// Each button owns a
// short-lived status so the result is visible without a toast system: an
// action that silently succeeds reads as an action that did nothing.
function ResponseActions({
  question,
  result,
  onReuse,
}: {
  question: string;
  result: AskKritonResponse;
  onReuse?: () => void;
}) {
  const [status, setStatus] = useState<Record<string, "idle" | "busy" | "done" | "error">>({});
  const [saveError, setSaveError] = useState("");

  function flash(key: string, value: "done" | "error") {
    setStatus((prev) => ({ ...prev, [key]: value }));
    window.setTimeout(() => setStatus((prev) => ({ ...prev, [key]: "idle" })), 1800);
  }

  // Copy gives the response body ALONE — no disclaimer, no sources, no
  // governance footer. It is the "paste this into an email" action, and the
  // boilerplate the app appends is not part of what Kriton said. Download
  // below is the archival counterpart and keeps all of it.
  async function copyAnswer() {
    try {
      await writeTextToClipboard(answerBodyOnly(result.answer?.text ?? ""));
      flash("copy", "done");
    } catch {
      flash("copy", "error");
    }
  }

  async function downloadArtifact(artifact: AskKritonResponse["artifacts"][number]) {
    const token = getAuthToken();
    if (!token) {
      setSaveError("Sign in to download generated documents.");
      return;
    }
    const key = `artifact-${artifact.id}`;
    setStatus((prev) => ({ ...prev, [key]: "busy" }));
    try {
      await downloadKritonArtifact(token, artifact);
      flash(key, "done");
    } catch {
      flash(key, "error");
    }
  }

  // Save is the only action that can fail for a reason the user must act on
  // (signed out, server down), so it surfaces its error text rather than just
  // flashing red.
  async function saveAnswer() {
    const token = getAuthToken();
    if (!token) {
      setSaveError("Sign in to save answers.");
      flash("save", "error");
      return;
    }
    setStatus((prev) => ({ ...prev, save: "busy" }));
    setSaveError("");
    try {
      await createSavedAnswer(token, {
        query_id: result.query_id,
        query_text: question,
        answer_text: result.answer?.text ?? "",
        risk_level: result.safety.risk_level,
      });
      flash("save", "done");
    } catch (err) {
      setSaveError(err instanceof ApiError ? err.message : "Could not save this answer.");
      flash("save", "error");
    }
  }

  // Icon-only, assistant-style: the action is named by its tooltip and
  // aria-label; a check mark confirms it worked.
  const copyAction = { key: "copy", icon: Copy, onClick: copyAnswer, title: "Copy" };
  const trailingActions = [
    { key: "save", icon: Bookmark, onClick: saveAnswer, title: "Save answer" },
    ...(onReuse ? [{ key: "reuse", icon: RefreshCw, onClick: onReuse, title: "Ask again" }] : []),
  ];

  function iconButton({ key, icon: Icon, onClick, title }: (typeof trailingActions)[number]) {
    const state = status[key] ?? "idle";
    return (
      <button
        key={key}
        type="button"
        onClick={onClick}
        title={state === "done" ? `${title} — done` : title}
        aria-label={title}
        disabled={state === "busy"}
        className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition disabled:opacity-50 ${
          state === "error"
            ? "bg-bad/10 text-bad"
            : state === "done"
              ? "text-ok"
              : "text-muted hover:bg-soft hover:text-ink"
        }`}
      >
        {state === "busy" ? (
          <Loader2 size={16} className="animate-spin" />
        ) : state === "done" ? (
          <Check size={16} />
        ) : (
          <Icon size={16} />
        )}
      </button>
    );
  }

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-0.5" aria-label="Response actions">
      {iconButton(copyAction)}
      {result.answer && (
        <AnswerFeedback queryId={result.query_id} question={question} answerText={result.answer.text} />
      )}
      {trailingActions.map(iconButton)}
      {result.answer && result.answer.citations.length > 0 && (
        <details className="group/sources basis-full sm:basis-auto">
          <summary
            title={`Sources (${result.answer.citations.length})`}
            aria-label={`Sources (${result.answer.citations.length})`}
            className="inline-flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-muted transition hover:bg-soft hover:text-ink group-open/sources:bg-soft group-open/sources:text-ink [&::-webkit-details-marker]:hidden"
          >
            <BookOpen size={16} />
            Sources
            <span className="min-w-[18px] rounded-full bg-brand/15 px-1.5 text-center text-[10px] font-bold leading-[18px] text-brand">
              {result.answer.citations.length}
            </span>
          </summary>
          <div className="mt-1 w-full min-w-0 rounded-xl border border-line bg-panel p-2 shadow-lg sm:w-[420px]">
            <div className="max-h-56 overscroll-contain overflow-y-auto pr-1 [scrollbar-gutter:stable]">
              {uniqueCitations(result.answer.citations).map((citation) => (
                <SourceButton key={citation.ref_id} citation={citation} />
              ))}
            </div>
          </div>
        </details>
      )}
      </div>
      {(result.artifacts ?? []).length > 0 && (
        <div className="mt-3 space-y-2">
          {result.artifacts.map((artifact) => {
            const key = `artifact-${artifact.id}`;
            const state = status[key] ?? "idle";
            return (
              <button
                key={artifact.id}
                type="button"
                onClick={() => void downloadArtifact(artifact)}
                disabled={state === "busy"}
                className="flex w-full items-center gap-3 rounded-xl border border-brand/30 bg-brand/5 px-3 py-2.5 text-left hover:bg-brand/10 disabled:opacity-60"
              >
                {state === "busy" ? <Loader2 size={17} className="animate-spin text-brand" /> : <FileText size={17} className="text-brand" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-semibold text-ink">{artifact.filename}</span>
                  <span className="block text-[11px] text-muted">Generated document · Click to download</span>
                </span>
                <Download size={15} className="text-brand" />
              </button>
            );
          })}
        </div>
      )}
      {result.artifact_error && (
        <div className="mt-3 flex items-start gap-2 rounded-xl border border-bad/30 bg-bad/5 px-3 py-2.5 text-xs leading-5 text-bad">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          {result.artifact_error}
        </div>
      )}
      <span className="sr-only" aria-live="polite">
        {Object.entries(status).find(([, state]) => state === "done")?.[0]
          ? "Response action completed"
          : Object.values(status).includes("error") ? "Response action failed" : ""}
      </span>
      {saveError && <p className="mt-1.5 text-[11px] font-medium text-bad">{saveError}</p>}
    </div>
  );
}

/** Hover actions on the user's own question bubble, mirroring the affordances
 * people expect from a chat UI. Kept deliberately separate from
 * ResponseActions: that toolbar acts on Kriton's answer (and can hit the
 * network to save), whereas everything here is local to the question text. */
function QuestionActions({ question, onEdit }: { question: string; onEdit?: () => void }) {
  const [status, setStatus] = useState<Record<string, "idle" | "done" | "error">>({});

  function flash(key: string, value: "done" | "error") {
    setStatus((prev) => ({ ...prev, [key]: value }));
    window.setTimeout(() => setStatus((prev) => ({ ...prev, [key]: "idle" })), 1800);
  }

  async function copyQuestion() {
    try {
      await writeTextToClipboard(question);
      flash("copy", "done");
    } catch {
      flash("copy", "error");
    }
  }

  // Uses the OS share sheet where the browser exposes one and falls back to the
  // clipboard everywhere else — navigator.share is missing in most desktop
  // browsers, and a button that silently does nothing is worse than one that
  // copies.
  async function shareQuestion() {
    try {
      if (typeof navigator !== "undefined" && navigator.share) {
        await navigator.share({ text: question });
      } else {
        await writeTextToClipboard(question);
      }
      flash("share", "done");
    } catch (err) {
      // Dismissing the OS share sheet rejects with AbortError. That is a
      // cancellation, not a failure, so it must not flash red.
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        flash("share", "error");
      }
    }
  }

  // "Edit" refills the composer rather than rewriting history: every question
  // already carries a query_id and a durable audit chain, so silently replacing
  // a past turn would break the audit trail. The edited question is asked as a
  // new turn, and the original stays on the record.
  //
  // Focus the visible composer and put the caret at the end of the restored text.
  function editQuestion() {
    if (!onEdit) return;
    onEdit();
    const box = document.querySelector<HTMLTextAreaElement>("[data-kriton-composer] textarea");
    if (box) {
      // Deferred: the value lands on the next render, and focusing before that
      // would put the caret in a textarea that is still empty.
      window.setTimeout(() => {
        box.focus({ preventScroll: true });
        box.setSelectionRange(box.value.length, box.value.length);
      }, 0);
    }
    flash("edit", "done");
  }

  const actions = [
    { key: "copy", label: "Copy message", icon: Copy, onClick: copyQuestion },
    { key: "share", label: "Share prompt", icon: Share2, onClick: shareQuestion },
    ...(onEdit ? [{ key: "edit", label: "Edit message", icon: PenLine, onClick: editQuestion }] : []),
  ];

  return (
    <div className="mt-1 flex items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
      {actions.map(({ key, label, icon: Icon, onClick }) => {
        const state = status[key] ?? "idle";
        return (
          <button
            key={key}
            type="button"
            onClick={onClick}
            title={label}
            aria-label={label}
            className={`rounded-md p-1.5 transition hover:bg-soft ${
              state === "error" ? "text-bad" : state === "done" ? "text-ok" : "text-muted hover:text-brand"
            }`}
          >
            {state === "done" ? <CheckCircle2 size={13} /> : <Icon size={13} />}
          </button>
        );
      })}
    </div>
  );
}

// Memoised: the composer's text lives in the page, so without this every
// keystroke re-rendered every answer (markdown, tables, charts) in the chat,
// which made typing lag in long conversations.
const ConversationTurn = memo(function ConversationTurn({
  turn,
  onFollowUp,
  onReuse,
}: {
  turn: Turn;
  onFollowUp?: (question: string, originalQuery: string) => void;
  onReuse?: (query: string) => void;
}) {
  const { submittedQuery, result, error, errorStatus, errorRequestId, loading } = turn;
  const followUps = useMemo(() => getFollowUpSuggestions(result, submittedQuery), [result, submittedQuery]);
  const safety = result?.safety ?? null;
  const route = result?.route ?? null;
  const outcome = result?.outcome ?? null;
  const outcomeStyle = outcome ? OUTCOME_STYLES[outcome] : null;
  const visibleLimitations = visibleAnswerLimitations(result?.answer?.limitations);
  const citationCount = result?.answer?.citations.length ?? 0;
  // A provider/composition failure travels the refusal route, but it is not a
  // policy decision — saying "policy blocked" sent users looking for a rule.
  const baseRouteLabel = outcome === "acknowledged"
    ? "Noted — kept for this conversation"
    : result?.next_action?.type === "report_incomplete"
    ? "Not answered — report incomplete"
    : result?.next_action?.type === "provider_rate_limited"
    ? "Not answered — AI provider usage allowance reached"
    : result?.next_action?.type === "request_budget_exhausted"
    ? "Not answered — request processing allowance reached"
    : result?.next_action?.type === "provider_request_too_large"
    ? "Not answered — AI request size limit reached"
    : result?.next_action?.type === "provider_access_blocked"
    ? "Not answered — AI service access blocked"
    : result?.next_action?.type === "composition_failed"
    ? "Not answered — please try again"
    : outcome === "unavailable"
    ? "Not answered — service unavailable"
    // The backend's completeness is the value recorded in the audit trail;
    // the limitation text is the fallback for answers stored before it existed.
    : (result?.answer?.completeness ?? (visibleLimitations.some((limitation) => limitation.includes("No factual answer was verified")) ? "none" : null)) === "none"
      ? "Not answered — insufficient evidence"
    : (result?.answer?.completeness ?? (visibleLimitations.some((limitation) => limitation.includes("Incomplete answer")) ? "partial" : null)) === "partial"
      ? "Partially answered — some parts incomplete"
    : route === "LLM"
    ? citationCount > 0
      ? "Answered — source grounded"
      : result?.answer?.computed_from_question
        ? "Answered — from figures in this conversation"
      // A drawn standard process the user did not type (QA cases E01, E03, E04).
      : visibleLimitations.some((limitation) => limitation.startsWith("General illustration"))
        ? "Answered — general illustration"
      : result?.visualization
        ? "Answered — structured from your input"
        : "Answered — no cited sources"
    : route === "CALCULATION"
      ? result?.next_action?.type === "calculation_input_invalid"
        ? "Not calculated — invalid input"
      : result?.calculation?.status === "clarification_required"
        ? "Clarification required — missing calculation input"
        : result?.calculation?.status === "undefined"
        ? "Calculation undefined — verified"
        : suppliedAnswerLabel(result?.answer ?? null) ?? "Answered — calculated and verified"
      : ROUTE_LABELS[route ?? ""] ?? route;
  const routeLabel = baseRouteLabel ? verifiedLabel(baseRouteLabel, result?.answer?.verification) : baseRouteLabel;
  // A withheld answer has nothing verified to report (25 Oct 2026).
  const verificationLine = baseRouteLabel?.startsWith("Not answered")
    ? null : verificationSummary(result?.answer?.verification);
  // The backend reports "answered" for these too; the badge must not say
  // "Answered" next to a line that says the answer was not (fully) given.
  const shownOutcomeStyle = routeLabel?.startsWith("Not answered")
    ? { label: "Not answered", dot: "bg-bad", text: "text-bad" }
    : routeLabel?.startsWith("Partially answered")
      ? { label: "Partial", dot: "bg-warn", text: "text-warn" }
      : outcomeStyle;

  return (
    <>
      <div className="group flex flex-col items-end">
        {/* The documents this question was asked with, above the bubble and
            aligned with it. Shown per turn rather than only in the composer so
            a conversation scrolled back to weeks later still says which file an
            answer was grounded in — without it, an answer full of the client's
            own figures has no visible origin at all. */}
        {turn.attachments?.length ? (
          <div className="mb-1.5 flex max-w-[82%] flex-col items-end gap-1">
            {turn.attachments.map((attachment) => (
              <div
                key={attachment.documentId}
                className="flex max-w-full items-center gap-1.5 rounded-lg border border-line bg-soft/70 px-2.5 py-1 text-[11px] text-muted"
                title={attachment.name}
              >
                <FileText size={11} className="shrink-0" />
                <span className="min-w-0 truncate font-medium text-ink">{attachment.name}</span>
                {attachment.chunkCount ? (
                  <span className="shrink-0">
                    · {attachment.chunkCount} section{attachment.chunkCount === 1 ? "" : "s"}
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
        <div data-kriton-question className="kriton-animate-msg-user kriton-user-query max-w-[82%] whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded-2xl rounded-tr-md border px-5 py-3 text-sm font-medium leading-6 text-ink shadow-sm">
          {submittedQuery}
        </div>
        <QuestionActions
          question={submittedQuery}
          onEdit={onReuse ? () => onReuse(submittedQuery) : undefined}
        />
      </div>

      {loading && <ThinkingIndicator message={turn.progressMessage} />}

      {!loading && error && (
        <div className="kriton-animate-msg-response min-w-0">
          <div className="rounded-2xl rounded-tl-md border border-bad/30 bg-bad/5 px-5 py-4 shadow-sm">
            {/* Names the real cause when the backend actually answered. The
                blanket "could not respond" is only honest for a transport
                failure, where there is no status to report. */}
            {(() => {
              // One state per failure (answer-state.ts): an access refusal
              // shows fixed copy and never the server's detail.
              const shown = stateForError(errorStatus ?? null, error);
              return (
                <>
                  <p className="text-sm font-semibold text-bad" data-answer-state={shown.state}>{shown.title}</p>
                  <p className="mt-1 text-xs text-bad/80">{shown.detail}</p>
                  {/* Quotable: the same id is on this request's lines in
                      backend/logs/kriton-requests.log. */}
                  {errorRequestId && <p className="mt-1 font-mono text-[11px] text-bad/60">Request ID: {errorRequestId}</p>}
                </>
              );
            })()}
          </div>
        </div>
      )}

      {result && safety && (
        <div className="kriton-animate-msg-response">
          <article className="min-w-0 w-full flex-1 py-1 text-ink">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <p className="text-sm font-bold text-ink">Kriton</p>
                  {shownOutcomeStyle && <span className={`h-2 w-2 rounded-full ${shownOutcomeStyle.dot}`} />}
                  {shownOutcomeStyle && <span className={`text-xs font-semibold ${shownOutcomeStyle.text}`}>{shownOutcomeStyle.label}</span>}
                </div>
                <p className="mt-0.5 text-xs text-muted">{routeLabel}</p>
                {verificationLine && <p className="mt-0.5 text-[11px] text-muted">{verificationLine}</p>}
              </div>
              <div className="flex items-center gap-2">
                <Link
                  href={`/audit-replay?correlation_id=${encodeURIComponent(result.correlation_id)}`}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-soft px-3 text-xs font-semibold text-ink hover:bg-line/40"
                >
                  <History size={13} />
                  View audit
                </Link>
              </div>
            </div>

            {result.effective_context && result.effective_context.task_type !== "general_question" && (
              <div className="mb-4 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
                <span className="font-bold text-ink">
                  {TASK_TYPES.find((task) => task.value === result.effective_context?.task_type)?.label ?? result.effective_context.task_type}
                </span>
                {result.effective_context.jurisdiction && <span>{result.effective_context.jurisdiction}</span>}
                {result.effective_context.framework && <span>{result.effective_context.framework.replaceAll("_", " ")}</span>}
                {result.effective_context.period_end && <span>Period end {result.effective_context.period_end}</span>}
                {result.effective_context.currency && <span>{result.effective_context.currency}</span>}
              </div>
            )}

            <div className="kriton-animate-answer-reveal">
              {result.answer ? (
                <>
                  <AnswerRenderer
                    text={result.answer.text}
                    visualization={result.visualization}
                    secondaryVisualizations={result.secondary_visualizations}
                    calculationResult={result.answer.calculation_result}
                    verifiedCharts={result.answer.verified_charts}
                  />
                  {/* Citations render from the footer's "Sources" control (see
                      ResponseActions), not from a separate block here. */}
                  {visibleLimitations.length > 0 && (
                    <div className="mt-4 space-y-2 border-t border-line pt-4">
                      {visibleLimitations.map((l, i) => (
                        <div key={i} className="flex items-start gap-2 text-xs leading-5 text-muted">
                          {l}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : !result.next_action ? (
                <p className="rounded-xl border border-line bg-soft p-4 text-sm italic leading-6 text-muted">
                  {(() => {
                    switch (stateForResult(result)) {
                      case "review-pending":
                        return "Review pending: a qualified reviewer must check this before an answer is released. No AI-generated response is shown until then.";
                      case "need-more-information":
                        return "Kriton needs more information to answer this. Please respond to the question above.";
                      case "service-unavailable":
                        return "Kriton is temporarily unavailable, so nothing was answered. Please try again in a moment.";
                      case "sources-unavailable":
                        return "No permitted source could support an answer to this, so none was given.";
                      default:
                        return outcome === "rejected"
                          ? "This request was blocked before processing."
                          : "This query was refused by the policy engine. No response was composed.";
                    }
                  })()}
                </p>
              ) : null}

              {result.next_action && (
                <div className="mt-4 text-base leading-7 text-ink">
                  <AnswerRenderer text={result.next_action.message} />
                </div>
              )}

              {result.answer && (
                <ResponseActions
                  question={submittedQuery}
                  result={result}
                  onReuse={onReuse ? () => onReuse(turn.query) : undefined}
                />
              )}

              {result.chart_offer && (
                <ChartOfferPrompt
                  offer={result.chart_offer}
                  onAccept={onFollowUp ? (question) => onFollowUp(question, submittedQuery) : undefined}
                />
              )}

              <ExploreFurther
                questions={followUps}
                onFollowUp={onFollowUp ? (question) => onFollowUp(question, submittedQuery) : undefined}
              />
            </div>
          </article>
        </div>
      )}
    </>
  );
});

export default function AskKritonPage() {
  const { session, profile, loading: authLoading } = useAuth();
  const [query, setQuery] = useState("");
  const [jurisdiction, setJurisdiction] = useState("");
  // Start from the jurisdiction saved in Settings → Kriton defaults, unless
  // one has already been picked for this conversation.
  useEffect(() => {
    if (!session) return;
    getMySettings(getAuthToken())
      .then((saved) => { if (saved.default_jurisdiction) setJurisdiction((current) => current || saved.default_jurisdiction); })
      .catch(() => undefined);
  }, [session]);
  const [mode, setMode] = useState("Kriton's choice");
  const framework = "";
  const periodStart = "";
  const periodEnd = "";
  const currency = "";
  const [engagementId, setEngagementId] = useState("");
  // Projects are engagements the user is a member of (GET /engagements).
  const [engagements, setEngagements] = useState<Engagement[]>([]);
  const [newProjectName, setNewProjectName] = useState("");
  const [projectError, setProjectError] = useState("");
  const [creatingProject, setCreatingProject] = useState(false);
  const [attachments, setAttachments] = useState<AttachmentState[]>([]);
  const [documents, setDocuments] = useState<WorkspaceDocument[]>([]);
  // Only successfully indexed uploads are sent. A failed extraction has no
  // chunks behind it, so passing its id would add nothing but noise.
  const readyAttachments: TurnAttachment[] = attachments
    .filter((a) => a.status === "success" && a.documentId)
    .map((a) => ({ documentId: a.documentId as string, name: a.name, chunkCount: a.chunkCount }));
  const [submitting, setSubmitting] = useState(false);
  const [conversations, setConversations] = useState<Conversation[]>(() =>
    typeof window === "undefined" ? [] : loadConversations(),
  );
  // The URL names the open chat, so a reload keeps it while arriving from the
  // dashboard or sidebar (plain /ask-kriton) starts a new one.
  const [activeId, setActiveIdState] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return chatIdFromUrl(window.location.search, loadConversations());
  });
  // The full copy of every chat (IndexedDB) replaces the quick one a moment
  // after load: a ten-question chat had reopened with only its first
  // question (19 Nov 2026). Merged, so a question asked meanwhile is kept.
  useEffect(() => {
    let cancelled = false;
    void loadFullConversations().then((stored) => {
      if (cancelled || !stored?.length) return;
      setConversations((shown) => mergeConversations(shown, stored));
      setActiveIdState((current) => current ?? chatIdFromUrl(window.location.search, stored));
    });
    return () => { cancelled = true; };
  }, []);
  // Chats kept on the server too, so logging out, clearing browser data or
  // another device no longer loses them (platform bugs list, Bug 4, Dec 2026).
  // `synced` is the updatedAt of each chat as the server last had it.
  const userId = session?.user?.id ?? "";
  const synced = useRef(new Map<string, number>());
  useEffect(() => {
    const token = session?.access_token;
    if (authLoading || !token || !userId) return;
    let cancelled = false;
    synced.current = new Map();
    void listKritonChats<Conversation>(token).then((server) => {
      if (cancelled) return;
      for (const chat of server) synced.current.set(chat.id, chat.updatedAt);
      const mine = server.map((chat) => ({ ...chat, ownerId: userId }));
      setConversations((shown) => mergeConversations(shown, mine));
      setActiveIdState((current) => current ?? chatIdFromUrl(window.location.search, mine));
    }).catch(() => {
      // The browser's own copy still works while the server is unreachable.
    });
    return () => { cancelled = true; };
  }, [authLoading, session?.access_token, userId]);
  useEffect(() => {
    const token = session?.access_token;
    if (!token || !userId) return;
    const timer = window.setTimeout(() => {
      for (const chat of conversations) {
        if (chat.ownerId !== userId || chat.turns.some((t) => t.loading)) continue;
        if ((synced.current.get(chat.id) ?? -1) >= chat.updatedAt) continue;
        synced.current.set(chat.id, chat.updatedAt);
        void saveKritonChat(token, chat).catch(() => synced.current.delete(chat.id));
      }
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [conversations, session?.access_token, userId]);
  const [focusMode, setFocusMode] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarPanel, setSidebarPanel] = useState<"chats" | "projects" | "sources" | null>(null);
  const [chatSearch, setChatSearch] = useState("");

  async function refreshDocuments() {
    const token = getAuthToken();
    if (!token) return;
    try {
      setDocuments(await listKritonAttachments(token, engagementId || undefined));
    } catch {
      // Upload remains available even when the saved-document library cannot load.
    }
  }

  // Load the saved-document library once signed in and whenever the engagement
  // scope changes, then re-attach the active conversation's documents so a
  // restored thread still shows what it was asked with. Fails soft: uploading
  // still works when the list cannot be fetched, the picker simply does not
  // appear. Uploads are covered by `onUploadComplete` instead.
  //
  // Keyed on the session token, not only on the engagement: getAuthToken()
  // reads a module-level cache that AuthContext fills asynchronously after
  // getSession() resolves, so on a fresh page load it is still "" during the
  // first render — waiting for an upload would leave the picker missing until
  // the user happened to attach something, which is exactly when they no
  // longer need it.
  useEffect(() => {
    if (authLoading) return;
    const token = session?.access_token;
    if (!token) return;
    let cancelled = false;
    void listKritonAttachments(token, engagementId || undefined).then((loadedDocuments) => {
      if (cancelled) return;
      setDocuments(loadedDocuments);
      const selectedIds = conversations.find((item) => item.id === activeId)?.documentIds ?? [];
      const restored = selectedIds
        .map((id) => loadedDocuments.find((item) => item.id === id && item.status === "READY"))
        .filter((item): item is WorkspaceDocument => Boolean(item))
        .map(attachmentFromDocument);
      if (restored.length > 0) {
        setAttachments(restored);
      }
    }).catch(() => {
      // Upload remains available even when the saved-document library cannot load.
    });
    return () => { cancelled = true; };
    // Reload when Supabase restores or changes the authenticated session, or
    // when the engagement scope changes; conversation changes are handled by
    // selectConversation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, session?.access_token, engagementId]);

  function setActiveId(id: string | null) {
    setActiveIdState(id);
    // Native replaceState integrates with the Next.js router (no reload, no
    // extra history entry per chat switch).
    window.history.replaceState(null, "", chatUrl(window.location.href, id));
  }

  function persist(next: Conversation[]) {
    setConversations(next);
    persistConversations(next);
  }

  /** `save: false` for transient updates (progress messages): saving
   * stringifies every stored chat, and doing that on each progress step while
   * an answer streamed in made the page lag. */
  function patchTurn(convId: string, turnId: string, patch: Partial<Turn>, save = true) {
    setConversations((prev) => {
      const next = prev.map((c) =>
        c.id !== convId ? c : { ...c, updatedAt: Date.now(), turns: c.turns.map((t) => (t.id !== turnId ? t : { ...t, ...patch })) },
      );
      if (save) persistConversations(next);
      return next;
    });
  }

  /** A new chat stays in the current project unless one is given. */
  function startNewChat(projectId?: string) {
    setActiveId(null);
    setQuery("");
    setAttachments([]);
    if (projectId !== undefined) setEngagementId(projectId);
  }

  async function createProject(event: FormEvent) {
    event.preventDefault();
    const name = newProjectName.trim();
    if (!name || !session?.access_token) return;
    setCreatingProject(true);
    setProjectError("");
    try {
      const created = await createEngagement(session.access_token, name);
      setEngagements((current) => [...current, created].sort((a, b) => a.name.localeCompare(b.name)));
      setNewProjectName("");
      startNewChat(created.id);
      setSidebarPanel(null);
    } catch (err) {
      setProjectError(err instanceof ApiError && err.status === 403
        ? "Only an Admin can create projects."
        : err instanceof ApiError ? err.message : "The project could not be created.");
    } finally {
      setCreatingProject(false);
    }
  }

  /** Seeds the composer with the suggestion + the just-answered turn's own
   * question as context — never auto-submits, the user stays in control. */
  const handleFollowUp = useCallback((question: string, originalTurnQuery: string) => {
    setQuery(`${question} Context: ${followUpContext(originalTurnQuery)}`);
  }, []);

  function selectConversation(id: string) {
    setActiveId(id);
    setQuery("");
    const conversation = conversations.find((item) => item.id === id);
    // Opening a chat switches to its project, so follow-ups are asked in it.
    setEngagementId(conversation?.engagementId ?? "");
    setAttachments(
      (conversation?.documentIds ?? [])
        .map((documentId) => documents.find((item) => item.id === documentId))
        .filter((item): item is WorkspaceDocument => Boolean(item) && item!.status === "READY")
        .map(attachmentFromDocument),
    );
  }

  function pinConversation(id: string) {
    persist(conversations.map((c) => (c.id === id ? { ...c, pinned: !c.pinned } : c)));
  }

  function renameConversation(id: string, title: string) {
    persist(conversations.map((c) => (c.id === id ? { ...c, title } : c)));
  }

  /** Export any thread from the sidebar, not just the one currently open —
   * looked up by id rather than using activeConversation, so downloading an
   * old chat does not require switching to it first. */
  function downloadConversation(id: string) {
    const conversation = conversations.find((c) => c.id === id);
    if (!conversation) return;
    downloadTextFile(
      conversationAsMarkdown(conversation),
      safeDownloadName(conversation.title || "kriton-chat", "md"),
    );
  }

  function deleteConversation(id: string) {
    persist(conversations.filter((c) => c.id !== id));
    synced.current.delete(id);
    const token = session?.access_token;
    if (token) void deleteKritonChat(token, id).catch(() => undefined);
    if (activeId === id) {
      setActiveId(null);
      // The active composer's pending selection no longer has a conversation.
      setAttachments([]);
    }
  }

  async function handleSubmit() {
    const trimmed = query.trim();
    if (!trimmed || submitting) return;
    const token = getAuthToken();
    if (!token) {
      setSubmitError("Please sign in before asking Kriton.");
      return;
    }

    const questions = splitQuestions(trimmed);
    const isNew = activeId === null;
    const convId = activeId ?? genId("conv");
    const now = timestamp();
    const priorConversation = conversations.find((c) => c.id === convId) ?? null;
    const completedTurns = [...(priorConversation?.turns ?? [])];
    // A single message sent while Kriton waits on its question answers it,
    // unless the user chose to send it as a new question.
    const open = openClarification(completedTurns);
    const reply = questions.length === 1 && open && newQuestionFor !== open.replyTo ? open : null;

    // Snapshot only the documents currently visible in the composer. Previous
    // turns retain their attachment metadata for display and audit, but must
    // never repopulate a later request implicitly. De-duplicate defensively in
    // case the same document entered through both upload and library selection.
    const turnAttachments: TurnAttachment[] = readyAttachments.filter(
      (attachment, index, selected) =>
        selected.findIndex((candidate) => candidate.documentId === attachment.documentId) === index,
    );
    const documentIds = turnAttachments.map((attachment) => attachment.documentId);

    const newTurns: Turn[] = questions.map((question) => ({
      id: genId("turn"), query: question, submittedQuery: question,
      result: null, error: null, loading: true,
      attachments: turnAttachments.length ? turnAttachments : undefined,
    }));
    setConversations((prev) => {
      const next = isNew
        ? [{ id: convId, title: questions[0].slice(0, 80), turns: newTurns, createdAt: now, updatedAt: now, pinned: false, documentIds,
            engagementId: engagementId || undefined, ownerId: userId || undefined }, ...prev]
        : prev.map((c) => (c.id === convId ? { ...c, updatedAt: now, documentIds, turns: [...c.turns, ...newTurns] } : c));
      persistConversations(next);
      return next;
    });
    if (isNew) {
      setActiveId(convId);
    }

    setQuery("");
    // The submitted attachments are captured on the turn above. Clear only the
    // composer selection so the sent query and files no longer remain in the
    // input box while the response is loading.
    setAttachments([]);
    setSubmitError(null);
    setSubmitting(true);
    try {
      for (const turn of newTurns) {
        const turnId = turn.id;
        // Outside the try: a failed turn shows it as its Request ID.
        const idempotencyKey = genId("idem");
        try {
      const response = await askKritonStream(
        token,
        {
          query: turn.submittedQuery,
          turn_id: turnId,
          request_id: idempotencyKey,
          // Backend limit (AskKritonRequest.previous_query max_length): a long
          // pasted previous message otherwise rejects the whole request (422).
          // A reply carries the request being clarified instead.
          previous_query: reply?.request || completedTurns.at(-1)?.submittedQuery.trim().slice(0, 4000) || undefined,
          jurisdiction,
          mode,
          clarification_cycle: reply?.cycle ?? 0,
          reply_to: reply?.replyTo,
          conversation_id: convId,
          conversation_history: conversationHistory(completedTurns, turn.submittedQuery),
          // An attached file defines the entity/source scope for questions
          // about it: a document miss is not replaced with same-name web
          // results (another company called "Apex"). A question that is not
          // about the file (an IFRS rule, arithmetic on its own figures) is
          // not limited to it (usesAttachedFile).
          document_ids: usesAttachedFile(turn.submittedQuery) ? documentIds : [],
          source_scope: documentIds.length && usesAttachedFile(turn.submittedQuery) ? "DOCUMENTS_ONLY" : "WEB_ONLY",
          task_context: {
            engagement_id: engagementId || null,
            jurisdiction: jurisdiction || null,
            framework: framework || null,
            period_start: periodStart || null,
            period_end: periodEnd || null,
            currency: currency || null,
            language: "en",
            intended_use: "research",
          },
        },
        idempotencyKey,
        ({ message }) => patchTurn(convId, turnId, { progressMessage: message }, false),
      );
      patchTurn(convId, turnId, { result: response, loading: false });
      completedTurns.push({ ...turn, result: response, loading: false });
    } catch (err) {
      patchTurn(convId, turnId, {
        error: err instanceof ApiError ? err.message : "Could not reach the orchestration service.",
        errorStatus: err instanceof ApiError ? err.status : null,
        errorRequestId: idempotencyKey,
        loading: false,
      });
        }
      }
    } finally {
      setSubmitting(false);
    }
  }

  const [submitError, setSubmitError] = useState<string | null>(null);
  // The question (by reply_to id) the user chose not to answer: their next
  // message goes as a new question. Kriton's next question resets it.
  const [newQuestionFor, setNewQuestionFor] = useState<string | null>(null);

  const activeConversation = conversations.find((c) => c.id === activeId) ?? null;
  const hasConversation = activeConversation !== null && activeConversation.turns.length > 0;
  const pendingQuestion = activeConversation && !submitting ? openClarification(activeConversation.turns) : null;
  const sorted = useMemo(() => sortConversations(conversations), [conversations]);
  const conversationSources = useMemo(
    () => uniqueCitations(conversations.flatMap((c) => c.turns.flatMap((t) => t.result?.answer?.citations ?? []))),
    [conversations],
  );
  const lastTurnLoading = activeConversation?.turns.at(-1)?.loading;
  const turnCount = activeConversation?.turns.length;

  const { scrollRef, onScroll: onConversationScroll } = useConversationScroll(activeId, turnCount ?? 0, Boolean(lastTurnLoading));

  useEffect(() => {
    const token = session?.access_token;
    if (!token) return;
    let cancelled = false;
    listEngagements(token)
      .then((items) => {
        if (!cancelled) {
          setEngagements(items);
          setEngagementId((current) => current || (items.length === 1 ? items[0].id : ""));
        }
      })
      .catch(() => {
        // No automatic engagement scope is available. The backend will ask a
        // targeted clarification if protected work requires one.
      });
    return () => { cancelled = true; };
  }, [session?.access_token]);

  const sidebarProps = {
    conversations: sorted,
    activeId,
    onSelect: selectConversation,
    onPin: pinConversation,
    onRename: renameConversation,
    onDownload: downloadConversation,
    onDelete: deleteConversation,
    onNewChat: () => startNewChat(),
    onOpenChats: () => { setChatSearch(""); setSidebarPanel("chats"); },
    onOpenProjects: () => setSidebarPanel("projects"),
    onOpenSources: () => setSidebarPanel("sources"),
  };

  return (
    <main data-focus={focusMode ? "on" : "off"} data-design="kriton-orbital-20261102" data-conversation={hasConversation ? "active" : "empty"} className="kriton-reference kriton-page-background relative h-dvh min-h-0 w-full min-w-0 overflow-hidden text-ink">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-soft" />
      <div className={`relative z-10 grid h-full min-h-0 w-full min-w-0 grid-cols-1 ${focusMode ? "" : "md:grid-cols-[252px_minmax(0,1fr)]"}`}>
        {!focusMode && <DesktopSidebar {...sidebarProps} showMenu />}
        {!focusMode && <MobileDrawer {...sidebarProps} showMenu open={mobileMenuOpen} onClose={() => setMobileMenuOpen(false)} />}

        <section className="relative flex min-h-0 min-w-0 flex-col">
          <button
            type="button"
            aria-pressed={focusMode}
            onClick={() => { setFocusMode((current) => !current); setMobileMenuOpen(false); setSidebarPanel(null); }}
            className="kriton-focus-toggle absolute right-4 top-3 z-30 rounded-lg border border-line bg-panel px-3 py-1.5 text-xs font-medium text-muted transition hover:text-ink"
          >
            {focusMode ? "Exit focus" : "Focus mode"}
          </button>
          <header className="relative z-10 flex h-14 shrink-0 items-center justify-end border-b border-line bg-panel/80 px-4 md:hidden">
            <button onClick={() => setMobileMenuOpen(true)} aria-label="Open recent chats" className="text-muted">
              <History size={19} />
            </button>
          </header>

          {sidebarPanel === "chats" && (
            <KritonPanel
              title="Chats"
              description="All your saved Kriton conversations. Search by title or by a question you asked."
              onClose={() => setSidebarPanel(null)}
            >
              <input
                id="chat-search"
                type="search"
                autoFocus
                value={chatSearch}
                onChange={(event) => setChatSearch(event.target.value)}
                placeholder="Search chats…"
                aria-label="Search chats"
                className="mb-3 w-full rounded-xl border border-line bg-soft px-3 py-2 text-sm text-ink outline-none focus:border-brand"
              />
              {(() => {
                const needle = chatSearch.trim().toLowerCase();
                const matches = needle
                  ? sorted.filter((c) => c.title.toLowerCase().includes(needle)
                      || c.turns.some((t) => t.submittedQuery.toLowerCase().includes(needle)))
                  : sorted;
                if (sorted.length === 0) {
                  return <p className="text-sm text-muted">No chats yet. Ask a question to start one.</p>;
                }
                if (matches.length === 0) {
                  return <p className="text-sm text-muted">No chats match “{chatSearch.trim()}”.</p>;
                }
                return (
                  <div className="space-y-1">
                    {matches.map((conversation) => {
                      const hit = needle && !conversation.title.toLowerCase().includes(needle)
                        ? conversation.turns.find((t) => t.submittedQuery.toLowerCase().includes(needle))?.submittedQuery
                        : undefined;
                      return (
                        <button
                          key={conversation.id}
                          type="button"
                          onClick={() => { selectConversation(conversation.id); setSidebarPanel(null); }}
                          className={`flex w-full items-center justify-between gap-4 rounded-xl px-3 py-2.5 text-left hover:bg-soft ${conversation.id === activeId ? "bg-soft" : ""}`}
                        >
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-semibold text-ink">{conversation.title}</span>
                            <span className="mt-0.5 block truncate text-xs text-muted">
                              {hit ? `“${hit}”` : `${conversation.turns.length} question${conversation.turns.length === 1 ? "" : "s"} · ${new Date(conversation.updatedAt).toLocaleDateString()}`}
                            </span>
                          </span>
                          <MessageSquare size={16} className="shrink-0 text-muted" />
                        </button>
                      );
                    })}
                  </div>
                );
              })()}
            </KritonPanel>
          )}

          {sidebarPanel === "projects" && (
            <KritonPanel
              title="Projects"
              description="Your client engagements. Chats in a project are asked under it, so Kriton checks your access and uses its documents."
              onClose={() => setSidebarPanel(null)}
            >
              {profile?.role === "Admin" && (
                <form onSubmit={createProject} className="mb-4 flex gap-2">
                  <input
                    id="new-project-name"
                    value={newProjectName}
                    onChange={(event) => setNewProjectName(event.target.value)}
                    placeholder="New project name, e.g. Acme Ltd — FY2026 audit"
                    maxLength={120}
                    aria-label="New project name"
                    className="min-w-0 flex-1 rounded-xl border border-line bg-soft px-3 py-2 text-sm text-ink outline-none focus:border-brand"
                  />
                  <button
                    type="submit"
                    disabled={creatingProject || !newProjectName.trim()}
                    className="shrink-0 rounded-xl bg-brand px-3 py-2 text-sm font-semibold text-white hover:bg-brand-2 disabled:opacity-60"
                  >
                    {creatingProject ? "Creating…" : "Create project"}
                  </button>
                </form>
              )}
              {projectError && <p className="mb-3 text-sm text-bad">{projectError}</p>}
              <div className="space-y-3">
                {[...engagements.map((e) => ({ id: e.id, name: e.name })), { id: "", name: "No project" }].map((project) => {
                  const chats = sorted.filter((c) => (c.engagementId ?? "") === project.id);
                  const documentCount = new Set(chats.flatMap((c) => c.documentIds ?? [])).size;
                  const current = engagementId === project.id;
                  if (!project.id && chats.length === 0 && engagements.length > 0) return null;
                  return (
                    <div key={project.id || "none"} className={`rounded-xl border p-3 ${current ? "border-brand/40 bg-brand/5" : "border-line"}`}>
                      <div className="flex items-center justify-between gap-3">
                        <span className="min-w-0">
                          <span className="flex items-center gap-2 text-sm font-semibold text-ink">
                            <FolderKanban size={15} className="shrink-0 text-brand" />
                            <span className="truncate">{project.name}</span>
                            {current && <span className="rounded-full bg-brand/10 px-2 py-0.5 text-[10px] font-bold text-brand">Current</span>}
                          </span>
                          <span className="mt-0.5 block text-xs text-muted">
                            {chats.length} chat{chats.length === 1 ? "" : "s"} · {documentCount} document{documentCount === 1 ? "" : "s"}
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() => { startNewChat(project.id); setSidebarPanel(null); }}
                          className="shrink-0 rounded-lg border border-line px-2.5 py-1.5 text-xs font-semibold text-ink hover:bg-soft"
                        >
                          New chat here
                        </button>
                      </div>
                      {chats.length > 0 && (
                        <div className="mt-2 space-y-0.5 border-t border-line pt-2">
                          {chats.slice(0, 8).map((conversation) => (
                            <button
                              key={conversation.id}
                              type="button"
                              onClick={() => { selectConversation(conversation.id); setSidebarPanel(null); }}
                              className="block w-full truncate rounded-lg px-2 py-1.5 text-left text-sm text-ink hover:bg-soft"
                            >
                              {conversation.title}
                            </button>
                          ))}
                          {chats.length > 8 && <p className="px-2 text-xs text-muted">and {chats.length - 8} more — search them in Chats.</p>}
                        </div>
                      )}
                    </div>
                  );
                })}
                {engagements.length === 0 && (
                  <p className="text-sm text-muted">
                    {profile?.role === "Admin"
                      ? "You have no projects yet. Create one above to group chats for a client or engagement."
                      : "You are not a member of any project yet. Ask your Admin to add you to an engagement."}
                  </p>
                )}
              </div>
            </KritonPanel>
          )}

          {sidebarPanel === "sources" && (
            <KritonPanel
              title="Sources"
              description="Sources cited across your Kriton conversations."
              onClose={() => setSidebarPanel(null)}
            >
              {conversationSources.length === 0 ? (
                <p className="text-sm text-muted">No cited sources yet. Sources used in answers will appear here.</p>
              ) : (
                <div className="space-y-1">
                  {conversationSources.map((citation) => (
                    <SourceButton key={citation.url || `${citation.ref_id}:${citation.title}`} citation={citation} />
                  ))}
                </div>
              )}
            </KritonPanel>
          )}



          <div ref={scrollRef} onScroll={onConversationScroll} role="region" aria-label="Conversation history" tabIndex={0} className="relative z-10 min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-4">
            <div className={`mx-auto min-h-full min-w-0 w-full max-w-5xl pb-16 pt-6 md:pb-24 md:pt-8 ${hasConversation ? "" : "kriton-dashboard-stage flex flex-col items-center"}`}>
              {!hasConversation ? (
                <div className="kriton-welcome flex w-full max-w-3xl flex-col items-center text-center">
                  <div className="kriton-welcome-intro w-full">
                    <div className="kriton-welcome-badge mb-4 inline-flex items-center gap-2 rounded-full border border-line bg-panel px-3 py-1 text-xs font-bold uppercase tracking-[0.18em] text-brand shadow-sm">
                      <Sparkles size={14} />
                      Ask Kriton
                    </div>
                    <h1 className="text-balance text-4xl font-bold tracking-normal text-ink md:text-5xl">
                      Get a governed answer<br /><span className="kriton-title-accent">from your sources.</span>
                    </h1>
                    <p className="mx-auto mt-4 max-w-2xl text-sm leading-6 text-muted">
                      Ask accounting, tax, audit, and finance questions with source checks, risk routing, and audit history.
                    </p>
                  </div>

                  <div className="kriton-welcome-input w-full">
                    <Composer
                      variant="hero"
                      query={query}
                      onQueryChange={setQuery}
                      onSubmit={handleSubmit}
                      attachments={attachments}
                      onAttachmentsChange={setAttachments}
                      documents={documents}
                      onUploadComplete={refreshDocuments}
                      engagementId={engagementId || undefined}
                      jurisdiction={jurisdiction}
                      onJurisdictionChange={setJurisdiction}
                      submitting={submitting}
                      error={submitError}
                    />
                  </div>

                  <div className="kriton-quick-modes mt-5 grid w-full grid-cols-2 gap-2 md:grid-cols-5">
                    {QUICK_MODES.map(({ label, icon: ModeIcon, prompt }) => (
                      <button
                        key={label}
                        type="button"
                        onClick={() => {
                          setMode(label);
                          setQuery((current) => `${prompt}${current}`.trim());
                        }}
                        className={`inline-flex h-10 items-center justify-center gap-2 rounded-xl border px-2 text-xs font-bold shadow-sm transition ${mode === label ? "border-brand/40 bg-brand/10 text-brand" : "border-line bg-panel text-ink hover:border-brand/30 hover:bg-soft"}`}
                      >
                        <ModeIcon size={16} />
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="mx-auto w-full min-w-0 max-w-3xl space-y-6">
                  {activeConversation?.turns.map((turn) => (
                    <div key={turn.id} className="min-w-0 space-y-6 border-b border-line/70 pb-7 last:border-b-0">
                      <ConversationTurn turn={turn} onFollowUp={handleFollowUp} onReuse={setQuery} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Kept outside the scroll region so the follow-up box stays in
              view however far back the conversation is scrolled. */}
          {hasConversation && (
            <div className="relative z-20 shrink-0 px-4 pb-4 pt-2 md:pb-5">
              {pendingQuestion && (
                <div className="mx-auto mb-2 flex w-full max-w-3xl flex-wrap items-center justify-between gap-2 rounded-lg border border-info/30 bg-info/10 px-3 py-2 text-xs text-ink">
                  <span>
                    {newQuestionFor === pendingQuestion.replyTo
                      ? "Your next message will be sent as a new question."
                      : "Your next message answers Kriton's question above."}
                  </span>
                  <button
                    type="button"
                    onClick={() => setNewQuestionFor((current) => current === pendingQuestion.replyTo ? null : pendingQuestion.replyTo)}
                    className="font-semibold text-info hover:underline"
                  >
                    {newQuestionFor === pendingQuestion.replyTo ? "Answer Kriton's question instead" : "Send as a new question"}
                  </button>
                </div>
              )}
              <Composer
                variant="sticky"
                query={query}
                onQueryChange={setQuery}
                jurisdiction={jurisdiction}
                onJurisdictionChange={setJurisdiction}
                onSubmit={handleSubmit}
                attachments={attachments}
                onAttachmentsChange={setAttachments}
                documents={documents}
                onUploadComplete={refreshDocuments}
                engagementId={engagementId || undefined}
                submitting={submitting}
                error={submitError}
              />
            </div>
          )}

        </section>
      </div>
    </main>
  );
}
