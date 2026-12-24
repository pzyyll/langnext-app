import {
  cleanup,
  computed,
  createAnimatedValue,
  effect,
  reduceMotion,
  signal,
  Text,
  token,
  untracked,
  View,
} from "nsh";
import { t } from "nsh/i18n";
import { motion } from "../../components/motion";
import { Button } from "../../components/ui/button";
import { Icon, type IconName, type IconTone } from "../../components/ui/icon";
import type {
  AiDocumentActivity,
  AiDocumentFailureStage,
  AiDocumentFailureTechnical,
} from "./agent/ai-job";
import type { AiTimelineOperation, AiTimelineStep, AiTimelineUnit } from "./agent/timeline";
import type { AiDocumentRepair, AiDocumentTimelineSnapshot } from "./ai-document-progress";

interface AiDocumentProgressCardProps {
  snapshot: AiDocumentTimelineSnapshot;
  activities: readonly AiDocumentActivity[];
  activitiesOmitted: number;
  failureCode: string | null;
  failureTechnical: AiDocumentFailureTechnical | null;
  compact: () => boolean;
}

const ACTIVITY_ACTION_KEYS: Record<string, Parameters<typeof t>[0]> = {
  doc_inspect: "documentTranslation.aiTimeline.details.activityActions.doc_inspect",
  doc_extract: "documentTranslation.aiTimeline.details.activityActions.doc_extract",
  doc_extract_image: "documentTranslation.aiTimeline.details.activityActions.doc_extract_image",
  ocr_region: "documentTranslation.aiTimeline.details.activityActions.ocr_region",
  pdf_render: "documentTranslation.aiTimeline.details.activityActions.pdf_render",
  pdf_overlay_page: "documentTranslation.aiTimeline.details.activityActions.pdf_overlay_page",
  pdf_compile_typst: "documentTranslation.aiTimeline.details.activityActions.pdf_compile_typst",
  pdf_assemble: "documentTranslation.aiTimeline.details.activityActions.pdf_assemble",
  doc_apply_edits: "documentTranslation.aiTimeline.details.activityActions.doc_apply_edits",
  measure_text: "documentTranslation.aiTimeline.details.activityActions.measure_text",
  doc_compose_image: "documentTranslation.aiTimeline.details.activityActions.doc_compose_image",
  workspace_file: "documentTranslation.aiTimeline.details.activityActions.workspace_file",
  workspace_list: "documentTranslation.aiTimeline.details.activityActions.workspace_list",
  workspace_delete: "documentTranslation.aiTimeline.details.activityActions.workspace_delete",
  timeline: "documentTranslation.aiTimeline.details.activityActions.timeline",
  doc_finalize: "documentTranslation.aiTimeline.details.activityActions.doc_finalize",
};

interface ActivityDetailSummary {
  pageCount?: number;
  completed?: number;
  total?: number;
  line?: number;
  column?: number;
  omittedDiagnostics?: number;
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** Reads only the whitelisted fields already projected by ai-job; unknown payload details never render. */
function activityDetailSummary(detail: string | null): ActivityDetailSummary {
  if (!detail) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(detail);
  } catch {
    return {};
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const record = parsed as Record<string, unknown>;
  const summary: ActivityDetailSummary = {};
  const pageCount = nonNegativeInteger(record.pageCount);
  if (pageCount !== undefined) summary.pageCount = pageCount;
  if (
    record.counts !== null &&
    typeof record.counts === "object" &&
    !Array.isArray(record.counts)
  ) {
    const counts = record.counts as Record<string, unknown>;
    const completed = nonNegativeInteger(counts.completed);
    const total = nonNegativeInteger(counts.total);
    if (completed !== undefined && total !== undefined && total > 0 && completed <= total) {
      summary.completed = completed;
      summary.total = total;
    }
  }
  if (
    record.diagnostic !== null &&
    typeof record.diagnostic === "object" &&
    !Array.isArray(record.diagnostic)
  ) {
    const diagnostic = record.diagnostic as Record<string, unknown>;
    const line = nonNegativeInteger(diagnostic.line);
    const column = nonNegativeInteger(diagnostic.column);
    if (line !== undefined && column !== undefined) {
      summary.line = line;
      summary.column = column;
    }
  }
  const omitted = nonNegativeInteger(record.omittedDiagnostics);
  if (omitted !== undefined && omitted > 0) summary.omittedDiagnostics = omitted;
  return summary;
}

export const FAILURE_STAGE_MESSAGES: Record<AiDocumentFailureStage, Parameters<typeof t>[0]> = {
  "prepare-job": "documentTranslation.failures.technical.stages.prepare-job",
  "load-checkpoint": "documentTranslation.failures.technical.stages.load-checkpoint",
  "prepare-workspace": "documentTranslation.failures.technical.stages.prepare-workspace",
  "open-session": "documentTranslation.failures.technical.stages.open-session",
  "submit-input": "documentTranslation.failures.technical.stages.submit-input",
  "await-model": "documentTranslation.failures.technical.stages.await-model",
  "collect-result": "documentTranslation.failures.technical.stages.collect-result",
  cleanup: "documentTranslation.failures.technical.stages.cleanup",
};

const TIMELINE_STRIPE_ANGLE = 115;
const TIMELINE_STRIPE_WIDTH = 6;
// One horizontal period of a diagonal repeating stripe: (2 × 6px) / sin(115°).
const TIMELINE_STRIPE_TRAVEL =
  (TIMELINE_STRIPE_WIDTH * 2) / Math.sin((TIMELINE_STRIPE_ANGLE * Math.PI) / 180);

type RowState =
  | "complete"
  | "active"
  | "issue"
  | "correcting"
  | "retrying"
  | "recovered"
  | "failed"
  | "stopped"
  | "paused"
  | "pending"
  | "not-run";

const ISSUE_KEYS: Record<AiTimelineOperation, Parameters<typeof t>[0]> = {
  "validate-output": "documentTranslation.aiTimeline.repair.issue.validate-output",
  "apply-edits": "documentTranslation.aiTimeline.repair.issue.apply-edits",
  compile: "documentTranslation.aiTimeline.repair.issue.compile",
  overlay: "documentTranslation.aiTimeline.repair.issue.overlay",
  assemble: "documentTranslation.aiTimeline.repair.issue.assemble",
};

/** Shared process card for every AI document format using only accepted Timeline data. */
function FailureTechnicalDetails(props: { technical: AiDocumentFailureTechnical }) {
  const stackRows = (props.technical.stack ?? "")
    .split("\n")
    .filter((text) => text.length > 0)
    .map((text, index) => ({ id: String(index), text }));
  const causeRows = (props.technical.causes ?? []).map((cause, index) => ({
    id: String(index),
    index: index + 1,
    errorName: cause.errorName ?? "",
    message: cause.message ?? "",
    stackRows: (cause.stack ?? "")
      .split("\n")
      .filter((text) => text.length > 0)
      .map((text, line) => ({ id: String(line), text })),
  }));
  return (
    <View
      testID="document-failure-technical"
      selectable
      class="w-full min-w-0 gap-1 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-2"
    >
      <Text class="w-full min-w-0 text-xs font-semibold text-foreground">
        {t("documentTranslation.failures.technical.title")}
      </Text>
      <Text testID="document-failure-stage" class="w-full min-w-0 text-xs text-foreground">
        {t("documentTranslation.failures.technical.stage", {
          stage: t(FAILURE_STAGE_MESSAGES[props.technical.stage]),
        })}
      </Text>
      <If when={Boolean(props.technical.reason)}>
        <Text class="w-full min-w-0 font-mono text-xs text-muted-foreground">
          {t("documentTranslation.failures.technical.reason", {
            reason: props.technical.reason ?? "",
          })}
        </Text>
      </If>
      <If when={Boolean(props.technical.errorName)}>
        <Text class="w-full min-w-0 font-mono text-xs text-muted-foreground">
          {t("documentTranslation.failures.technical.error", {
            error: props.technical.errorName ?? "",
          })}
        </Text>
      </If>
      <If when={Boolean(props.technical.lastActivity)}>
        <Text class="w-full min-w-0 font-mono text-xs text-muted-foreground">
          {t("documentTranslation.failures.technical.lastActivity", {
            activity: props.technical.lastActivity ?? "",
          })}
        </Text>
      </If>
      <If when={Boolean(props.technical.message)}>
        <Text class="w-full min-w-0 text-xs font-medium text-foreground">
          {t("documentTranslation.failures.technical.message")}
        </Text>
        <Text
          testID="document-failure-message"
          class="w-full min-w-0 font-mono text-xs text-foreground"
        >
          {props.technical.message ?? ""}
        </Text>
      </If>
      <If when={stackRows.length > 0}>
        <Text class="w-full min-w-0 text-xs font-medium text-foreground">
          {t("documentTranslation.failures.technical.stack")}
        </Text>
        <Each of={stackRows} key={(row) => row.id}>
          {(row) => (
            <Text class="w-full min-w-0 font-mono text-xs text-muted-foreground">{row().text}</Text>
          )}
        </Each>
      </If>
      <Each of={causeRows} key={(row) => row.id}>
        {(row) => (
          <View
            testID="document-failure-cause"
            class="w-full min-w-0 gap-1 border-t border-destructive/20 pt-1.5"
          >
            <Text class="w-full min-w-0 text-xs font-semibold text-foreground">
              {t("documentTranslation.failures.technical.causedBy", {
                index: row().index,
                error: row().errorName,
              })}
            </Text>
            <If when={row().message.length > 0}>
              <Text class="w-full min-w-0 font-mono text-xs text-foreground">{row().message}</Text>
            </If>
            <Each of={row().stackRows} key={(line) => line.id}>
              {(line) => (
                <Text class="w-full min-w-0 font-mono text-xs text-muted-foreground">
                  {line().text}
                </Text>
              )}
            </Each>
          </View>
        )}
      </Each>
    </View>
  );
}

export function AiDocumentProgressCard(props: AiDocumentProgressCardProps) {
  const showDetails = signal(false);
  const userShowAll = signal<"unset" | "all" | "key">("unset");
  const stripeOffset = createAnimatedValue(0);
  const activeStripeStep = computed(() =>
    props.snapshot.outcome === "running" ? props.snapshot.currentId : null,
  );

  effect(() => {
    const activeId = activeStripeStep();
    const still = reduceMotion();
    untracked(() => stripeOffset.set(0));
    if (activeId === null || still) return;
    void stripeOffset.keyframes([0, TIMELINE_STRIPE_TRAVEL], {
      duration: motion.timelineStripeSweep.duration,
      easing: motion.timelineStripeSweep.easing,
      iterations: "infinite",
    });
    cleanup(() => {
      void stripeOffset.stop();
    });
  });

  const stripeBackground = (step: AiTimelineStep): string => {
    const issue =
      props.snapshot.repair?.stepId === step.id && props.snapshot.repair.status === "issue";
    const strong = token(issue ? "timeline-stripe-warning" : "timeline-stripe");
    const soft = token(issue ? "timeline-stripe-warning-soft" : "timeline-stripe-soft");
    return `repeating-linear-gradient(${TIMELINE_STRIPE_ANGLE}deg, ${strong} 0 ${TIMELINE_STRIPE_WIDTH}px, ${soft} ${TIMELINE_STRIPE_WIDTH}px ${TIMELINE_STRIPE_WIDTH * 2}px)`;
  };

  const steps = () => props.snapshot.steps;
  const currentIndex = () => steps().findIndex((step) => step.id === props.snapshot.currentId);
  const completedCount = () => steps().filter((step) => step.status === "completed").length;
  const planReady = () =>
    steps().length > 0 &&
    props.snapshot.outcome === "running" &&
    props.snapshot.currentId === null &&
    completedCount() === 0 &&
    props.snapshot.repair === null;
  const allComplete = () =>
    steps().length > 0 &&
    (props.snapshot.outcome === "succeeded" || completedCount() === steps().length);
  const effectiveShowAll = () => {
    if (userShowAll() === "all") return true;
    if (userShowAll() === "key") return false;
    return planReady();
  };
  const toggleShowAll = () => {
    userShowAll.set(effectiveShowAll() ? "key" : "all");
  };
  const toggleVisible = () => steps().length > 3 && !(planReady() && userShowAll() === "unset");

  const visibleSteps = (): readonly AiTimelineStep[] => {
    const list = steps();
    if (list.length <= 3 || effectiveShowAll()) return list;
    const active = currentIndex();
    const firstPending = list.findIndex((step) => step.status === "pending");
    const focus = active >= 0 ? active : firstPending >= 0 ? firstPending : list.length - 1;
    const start = Math.min(Math.max(0, focus - 1), Math.max(0, list.length - 3));
    return list.slice(start, start + 3);
  };

  const hostStateHeading = () => {
    if (props.snapshot.outcome === "succeeded") {
      return t("documentTranslation.aiTimeline.heading.complete");
    }
    if (props.snapshot.outcome === "failed") {
      return t("documentTranslation.aiTimeline.heading.failed");
    }
    if (props.snapshot.outcome === "stopped") {
      return t("documentTranslation.aiTimeline.heading.stopped");
    }
    if (props.snapshot.outcome === "needs-confirmation") {
      return t("documentTranslation.aiTimeline.heading.paused");
    }
    return props.snapshot.hostState === "planning"
      ? t("documentTranslation.aiTimeline.host.planning")
      : t("documentTranslation.aiTimeline.host.reading");
  };

  const heading = () => {
    if (steps().length === 0) return hostStateHeading();
    if (allComplete()) return t("documentTranslation.aiTimeline.heading.complete");
    if (props.snapshot.outcome === "failed") {
      return t("documentTranslation.aiTimeline.heading.failed");
    }
    if (props.snapshot.outcome === "stopped") {
      return t("documentTranslation.aiTimeline.heading.stopped");
    }
    if (props.snapshot.outcome === "needs-confirmation") {
      return t("documentTranslation.aiTimeline.heading.paused");
    }
    const active = currentIndex();
    if (active >= 0) {
      return t("documentTranslation.aiTimeline.heading.stepWithTitle", {
        current: active + 1,
        total: steps().length,
        title: steps()[active]!.title,
      });
    }
    return completedCount() === 0
      ? t("documentTranslation.aiTimeline.heading.planReady")
      : t("documentTranslation.aiTimeline.heading.waitingNext");
  };

  const completedLabel = () =>
    t("documentTranslation.aiTimeline.completed", {
      completed: completedCount(),
      total: steps().length,
    });

  const segmentClass = (step: AiTimelineStep) => {
    const active = step.id === props.snapshot.currentId;
    if (step.status === "completed") return "bg-foreground/70";
    if (active && props.snapshot.outcome === "running" && step.id === props.snapshot.currentId) {
      return "bg-muted-foreground/20";
    }
    if (active && props.snapshot.outcome === "failed") return "bg-destructive";
    return "bg-muted-foreground/25";
  };

  const rowState = (step: AiTimelineStep): RowState => {
    const snapshot = props.snapshot;
    const repair = snapshot.repair?.stepId === step.id ? snapshot.repair : null;
    if (step.status === "completed" || snapshot.outcome === "succeeded") {
      return repair?.status === "recovered" ? "recovered" : "complete";
    }
    if (snapshot.currentId === step.id) {
      switch (snapshot.outcome) {
        case "failed":
          return "failed";
        case "stopped":
          return "stopped";
        case "needs-confirmation":
          return "paused";
        default:
          if (repair) {
            switch (repair.status) {
              case "issue":
                return "issue";
              case "correcting":
                return "correcting";
              case "retrying":
                return "retrying";
              case "recovered":
                return "recovered";
              case "failed":
                return "failed";
            }
          }
          return "active";
      }
    }
    if (step.status === "in_progress") {
      return snapshot.outcome === "failed"
        ? "failed"
        : snapshot.outcome === "stopped"
          ? "stopped"
          : "active";
    }
    if (snapshot.outcome === "failed" || snapshot.outcome === "stopped") return "not-run";
    return "pending";
  };

  const rowLabel = (step: AiTimelineStep): string => {
    const state = rowState(step);
    const repair = props.snapshot.repair?.stepId === step.id ? props.snapshot.repair : null;
    switch (state) {
      case "complete":
        return t("documentTranslation.aiTimeline.status.complete");
      case "active":
        return t("documentTranslation.aiTimeline.status.active");
      case "issue":
        return t("documentTranslation.aiTimeline.status.issue");
      case "correcting":
        return t("documentTranslation.aiTimeline.status.correcting");
      case "retrying":
        return t("documentTranslation.aiTimeline.status.retrying", {
          count: repair?.retries ?? 0,
        });
      case "recovered":
        if (repair?.manual) return t("documentTranslation.aiTimeline.status.recoveredManual");
        return (repair?.retries ?? 0) === 1
          ? t("documentTranslation.aiTimeline.status.recoveredAutoOne")
          : t("documentTranslation.aiTimeline.status.recoveredAutoMany", {
              count: repair?.retries ?? 0,
            });
      case "failed":
        return t("documentTranslation.aiTimeline.status.failed");
      case "stopped":
        return t("documentTranslation.aiTimeline.status.stopped");
      case "paused":
        return t("documentTranslation.aiTimeline.status.paused");
      case "pending":
        return t("documentTranslation.aiTimeline.status.pending");
      case "not-run":
        return t("documentTranslation.aiTimeline.status.notRun");
    }
  };

  const rowIcon = (step: AiTimelineStep): IconName => {
    switch (rowState(step)) {
      case "complete":
      case "recovered":
        return "mdi:check";
      case "active":
      case "correcting":
      case "retrying":
        return "mdi:refresh";
      case "issue":
        return "alert-circle";
      case "paused":
        return "mdi:pause";
      case "failed":
        return "mdi:close";
      case "stopped":
        return "mdi:stop-circle-outline";
      case "pending":
        return "mdi:dots-horizontal";
      case "not-run":
        return "mdi:dots-horizontal";
    }
  };

  const rowTone = (step: AiTimelineStep): IconTone => {
    switch (rowState(step)) {
      case "complete":
      case "recovered":
        return "success";
      case "active":
      case "correcting":
      case "retrying":
        return "brand";
      case "issue":
      case "paused":
        return "warning";
      case "failed":
        return "destructive";
      default:
        return "muted-foreground";
    }
  };

  const rowToneClass = (step: AiTimelineStep) => {
    switch (rowState(step)) {
      case "complete":
      case "recovered":
        return "text-success-ink";
      case "active":
      case "correcting":
      case "retrying":
        return "text-brand";
      case "issue":
      case "paused":
        return "text-warning-ink";
      case "failed":
        return "text-destructive-ink";
      default:
        return "text-muted-foreground";
    }
  };

  const rowSpin = (step: AiTimelineStep) => {
    const state = rowState(step);
    return state === "active" || state === "correcting" || state === "retrying";
  };

  const countsLabel = (unit: AiTimelineUnit, completed: number, total: number) =>
    t("documentTranslation.aiTimeline.counts", {
      unit: t(`documentTranslation.aiUnits.${unit}` as Parameters<typeof t>[0]),
      completed,
      total,
    });

  const activeDetail = (step: AiTimelineStep): string | null => {
    if (step.id !== props.snapshot.currentId || props.snapshot.outcome !== "running") {
      return null;
    }
    const parts: string[] = [];
    if (step.note) parts.push(step.note);
    const progress = step.progress;
    if (progress) parts.push(countsLabel(progress.unit, progress.completed, progress.total));
    return parts.length > 0 ? parts.join(" · ") : null;
  };

  const repairNote = (step: AiTimelineStep): string | null => {
    const repair: AiDocumentRepair | null =
      props.snapshot.repair?.stepId === step.id ? props.snapshot.repair : null;
    if (!repair) return null;
    const cause = t(ISSUE_KEYS[repair.operation]);
    switch (repair.status) {
      case "issue":
        return cause;
      case "correcting":
        return cause + " " + t("documentTranslation.aiTimeline.repair.correcting");
      case "retrying":
        return cause + " " + t("documentTranslation.aiTimeline.repair.retrying");
      case "recovered":
        if (repair.manual) {
          return cause + " " + t("documentTranslation.aiTimeline.repair.recoveredManual");
        }
        return (
          cause +
          " " +
          (repair.retries === 1
            ? t("documentTranslation.aiTimeline.repair.recoveredAutoOne")
            : t("documentTranslation.aiTimeline.repair.recoveredAutoMany", {
                count: repair.retries,
              }))
        );
      case "failed":
        return (
          cause +
          " " +
          (repair.retries === 1
            ? t("documentTranslation.aiTimeline.repair.failedOne")
            : t("documentTranslation.aiTimeline.repair.failedMany", {
                count: repair.retries,
              }))
        );
    }
  };

  const repairNoteClass = (step: AiTimelineStep) => {
    const status = props.snapshot.repair?.stepId === step.id ? props.snapshot.repair.status : null;
    if (status === "recovered") return "border border-success/25 bg-success/10";
    if (status === "failed") return "border border-destructive/25 bg-destructive/10";
    return "border border-warning/25 bg-warning/10";
  };

  const activityAction = (tool: string): string =>
    t(
      ACTIVITY_ACTION_KEYS[tool] ??
        "documentTranslation.aiTimeline.details.activityActions.processDocument",
    );

  const activityLine = (activity: AiDocumentActivity): string => {
    if (activity.kind === "attempt") {
      return t("documentTranslation.aiTimeline.details.attempt", { count: activity.attempt });
    }
    const action = activityAction(activity.tool);
    if (activity.kind === "tool-call") {
      return t("documentTranslation.aiTimeline.details.activityCall", { action });
    }
    const result = t(
      activity.failed
        ? "documentTranslation.aiTimeline.details.activityFailed"
        : "documentTranslation.aiTimeline.details.activityComplete",
      { action },
    );
    const summary = activityDetailSummary(activity.detail);
    const notes: string[] = [];
    if (summary.pageCount !== undefined) {
      notes.push(
        t("documentTranslation.aiTimeline.details.activityPageCount", {
          count: summary.pageCount,
        }),
      );
    }
    if (summary.completed !== undefined && summary.total !== undefined) {
      notes.push(
        t("documentTranslation.aiTimeline.details.activityProgress", {
          completed: summary.completed,
          total: summary.total,
        }),
      );
    }
    if (summary.line !== undefined && summary.column !== undefined) {
      notes.push(
        t("documentTranslation.aiTimeline.details.activityDiagnosticLocation", {
          line: summary.line,
          column: summary.column,
        }),
      );
    }
    if (summary.omittedDiagnostics !== undefined) {
      notes.push(
        t(
          summary.omittedDiagnostics === 1
            ? "documentTranslation.aiTimeline.details.activityOmittedDiagnosticOne"
            : "documentTranslation.aiTimeline.details.activityOmittedDiagnosticMany",
          { count: summary.omittedDiagnostics },
        ),
      );
    }
    return notes.length > 0 ? `${result} · ${notes.join(" · ")}` : result;
  };

  const waitingSpin = () => steps().length === 0 && props.snapshot.outcome === "running";
  const activityLong = (activity: AiDocumentActivity) =>
    Array.from(activityLine(activity)).length > 160;
  const activitySpans = (activity: AiDocumentActivity) => {
    const points = Array.from(activityLine(activity));
    const spans: Array<{ id: string; text: string }> = [];
    for (let index = 0; index < points.length; index += 24) {
      spans.push({
        id: `${activity.id}-${index}`,
        text: points.slice(index, index + 24).join(""),
      });
    }
    return spans;
  };

  return (
    <View testID="document-ai-timeline" class="w-full min-w-0 gap-3">
      <If when={steps().length > 0}>
        <View testID="document-timeline-summary" class="w-full min-w-0 gap-1.5">
          <If
            when={props.compact()}
            else={
              <View class="w-full min-w-0 flex-row items-start justify-between gap-3">
                <Text
                  testID="document-timeline-heading"
                  class="min-w-0 flex-1 text-sm font-semibold text-foreground"
                >
                  {heading()}
                </Text>
                <Text
                  testID="document-timeline-completed"
                  class="shrink-0 text-xs tabular-nums text-muted-foreground"
                >
                  {completedLabel()}
                </Text>
              </View>
            }
          >
            <Text
              testID="document-timeline-heading"
              class="w-full min-w-0 whitespace-normal text-sm font-semibold text-foreground"
            >
              {heading()}
            </Text>
            <Text
              testID="document-timeline-completed"
              class="w-full min-w-0 text-xs tabular-nums text-muted-foreground"
            >
              {completedLabel()}
            </Text>
          </If>
        </View>
        <View testID="document-timeline-segments" class="w-full min-w-0 flex-row gap-1.5">
          <Each of={steps()} key={(step) => step.id}>
            {(step) => (
              <View
                testID={`document-timeline-segment-${step().id}`}
                accessibilityLabel={t("documentTranslation.aiTimeline.segments.label", {
                  current: steps().findIndex((item) => item.id === step().id) + 1,
                  total: steps().length,
                  status: rowLabel(step()),
                })}
                class={`relative h-2 min-w-0 flex-1 overflow-hidden rounded-full ${segmentClass(step())}`}
              >
                <If
                  when={
                    step().id === props.snapshot.currentId && props.snapshot.outcome === "running"
                  }
                >
                  <View
                    testID={`document-timeline-segment-sweep-${step().id}`}
                    accessibilityElementsHidden={true}
                    class="absolute inset-y-0"
                    // One stripe period of oversize lets the native transform loop without exposing a seam.
                    style={{
                      left: -TIMELINE_STRIPE_TRAVEL,
                      right: -TIMELINE_STRIPE_TRAVEL,
                      backgroundImage: stripeBackground(step()),
                      transform: [{ translateX: stripeOffset }],
                    }}
                  />
                </If>
              </View>
            )}
          </Each>
        </View>
      </If>

      <View
        testID="document-timeline-process"
        class="w-full min-w-0 gap-3 rounded-xl border border-border bg-muted p-4"
      >
        <If
          when={props.compact()}
          else={
            <View class="w-full min-w-0 flex-row items-center justify-between gap-3">
              <View class="min-w-0 flex-1 flex-row flex-wrap items-center gap-x-3 gap-y-1">
                <Text
                  testID="document-timeline-process-title"
                  class="min-w-0 text-sm font-semibold text-foreground"
                >
                  {t("documentTranslation.aiTimeline.process.title")}
                </Text>
                <If when={toggleVisible()}>
                  <Button
                    testID="document-timeline-all-toggle"
                    class="shrink-0"
                    variant="ghost"
                    size="xs"
                    expanded={effectiveShowAll()}
                    accessibilityLabel={
                      effectiveShowAll()
                        ? t("documentTranslation.aiTimeline.disclosures.collapse")
                        : t("documentTranslation.aiTimeline.disclosures.showAll")
                    }
                    onPress={toggleShowAll}
                  >
                    <Text class="text-xs font-medium text-brand">
                      {effectiveShowAll()
                        ? t("documentTranslation.aiTimeline.disclosures.collapse")
                        : t("documentTranslation.aiTimeline.disclosures.showAll")}
                    </Text>
                  </Button>
                </If>
              </View>
              <Button
                testID="document-timeline-details-toggle"
                class="shrink-0"
                variant="ghost"
                size="xs"
                expanded={showDetails()}
                accessibilityLabel={
                  showDetails()
                    ? t("documentTranslation.aiTimeline.disclosures.hideDetails")
                    : t("documentTranslation.aiTimeline.disclosures.showDetails")
                }
                onPress={() => showDetails.set(!showDetails())}
              >
                <Text class="text-xs font-medium text-muted-foreground">
                  {showDetails()
                    ? t("documentTranslation.aiTimeline.disclosures.hideDetails")
                    : t("documentTranslation.aiTimeline.disclosures.showDetails")}
                </Text>
                <Icon
                  name={showDetails() ? "mdi:chevron-up" : "mdi:chevron-down"}
                  tone="muted-foreground"
                  class="size-3.5 shrink-0"
                />
              </Button>
            </View>
          }
        >
          <View class="w-full min-w-0 gap-2">
            <Text
              testID="document-timeline-process-title"
              class="w-full min-w-0 text-sm font-semibold text-foreground"
            >
              {t("documentTranslation.aiTimeline.process.title")}
            </Text>
            <View class="w-full min-w-0 flex-row flex-wrap items-center gap-x-3 gap-y-1">
              <If when={toggleVisible()}>
                <Button
                  testID="document-timeline-all-toggle"
                  variant="ghost"
                  size="xs"
                  expanded={effectiveShowAll()}
                  accessibilityLabel={
                    effectiveShowAll()
                      ? t("documentTranslation.aiTimeline.disclosures.collapse")
                      : t("documentTranslation.aiTimeline.disclosures.showAll")
                  }
                  onPress={toggleShowAll}
                >
                  <Text class="text-xs font-medium text-brand">
                    {effectiveShowAll()
                      ? t("documentTranslation.aiTimeline.disclosures.collapse")
                      : t("documentTranslation.aiTimeline.disclosures.showAll")}
                  </Text>
                </Button>
              </If>
              <Button
                testID="document-timeline-details-toggle"
                variant="ghost"
                size="xs"
                expanded={showDetails()}
                accessibilityLabel={
                  showDetails()
                    ? t("documentTranslation.aiTimeline.disclosures.hideDetails")
                    : t("documentTranslation.aiTimeline.disclosures.showDetails")
                }
                onPress={() => showDetails.set(!showDetails())}
              >
                <Text class="text-xs font-medium text-muted-foreground">
                  {showDetails()
                    ? t("documentTranslation.aiTimeline.disclosures.hideDetails")
                    : t("documentTranslation.aiTimeline.disclosures.showDetails")}
                </Text>
                <Icon
                  name={showDetails() ? "mdi:chevron-up" : "mdi:chevron-down"}
                  tone="muted-foreground"
                  class="size-3.5 shrink-0"
                />
              </Button>
            </View>
          </View>
        </If>

        <If when={steps().length === 0}>
          <View class="w-full min-w-0 flex-row items-center gap-2.5 py-0.5">
            <Icon
              name={props.snapshot.outcome === "running" ? "mdi:refresh" : "mdi:dots-horizontal"}
              tone={props.snapshot.outcome === "running" ? "brand" : "muted-foreground"}
              class={
                waitingSpin()
                  ? "size-4 shrink-0 animate-spin motion-reduce:animate-none"
                  : "size-4 shrink-0"
              }
            />
            <Text
              testID="document-timeline-waiting"
              class="min-w-0 flex-1 text-sm font-medium text-foreground"
            >
              {heading()}
            </Text>
          </View>
        </If>

        <If when={steps().length > 0}>
          <View testID="document-timeline-steps" class="w-full min-w-0 gap-3.5">
            <Each of={visibleSteps()} key={(step) => step.id}>
              {(step) => (
                <View
                  testID={`document-timeline-step-${step().id}`}
                  class="w-full min-w-0 flex-row items-start gap-2.5"
                >
                  <View class="mt-0.5 size-5 shrink-0 items-center justify-center">
                    <If
                      when={rowState(step()) === "pending" || rowState(step()) === "not-run"}
                      else={
                        <Icon
                          name={rowIcon(step())}
                          tone={rowTone(step())}
                          class={
                            rowSpin(step())
                              ? "size-4 shrink-0 animate-spin motion-reduce:animate-none"
                              : "size-4 shrink-0"
                          }
                        />
                      }
                    >
                      <View class="size-4 shrink-0 rounded-full border-2 border-muted-foreground/55" />
                    </If>
                  </View>
                  <View class="min-w-0 flex-1 gap-1">
                    <If
                      when={props.compact()}
                      else={
                        <View class="w-full min-w-0 flex-row items-start justify-between gap-3">
                          <Text
                            testID={`document-timeline-step-title-${step().id}`}
                            class="min-w-0 flex-1 text-sm font-medium text-foreground"
                          >
                            {step().title}
                          </Text>
                          <Text
                            testID={`document-timeline-step-status-${step().id}`}
                            class={`shrink-0 text-xs font-medium ${rowToneClass(step())}`}
                          >
                            {rowLabel(step())}
                          </Text>
                        </View>
                      }
                    >
                      <Text
                        testID={`document-timeline-step-title-${step().id}`}
                        class="w-full min-w-0 text-sm font-medium text-foreground"
                      >
                        {step().title}
                      </Text>
                      <Text
                        testID={`document-timeline-step-status-${step().id}`}
                        class={`w-full min-w-0 text-xs font-medium ${rowToneClass(step())}`}
                      >
                        {rowLabel(step())}
                      </Text>
                    </If>
                    <If when={activeDetail(step()) !== null}>
                      <Text
                        testID={`document-timeline-step-detail-${step().id}`}
                        class="w-full min-w-0 text-xs text-muted-foreground"
                      >
                        {activeDetail(step()) ?? ""}
                      </Text>
                    </If>
                    <If when={repairNote(step()) !== null}>
                      <View
                        testID={`document-timeline-step-note-${step().id}`}
                        class={`w-full min-w-0 rounded-lg px-2.5 py-2 ${repairNoteClass(step())}`}
                      >
                        <Text class="w-full min-w-0 text-xs text-foreground">
                          {repairNote(step()) ?? ""}
                        </Text>
                      </View>
                    </If>
                  </View>
                </View>
              )}
            </Each>
          </View>
        </If>

        <If when={showDetails()}>
          <View
            testID="document-timeline-details"
            selectable
            class="w-full min-w-0 gap-1.5 rounded-lg border border-border bg-card px-3 py-2.5"
          >
            <If when={props.failureCode !== null}>
              <Text class="w-full min-w-0 font-mono text-xs text-foreground">
                {t("documentTranslation.failures.failureCode", {
                  code: props.failureCode ?? "",
                })}
              </Text>
            </If>
            <If when={props.failureTechnical !== null}>
              <FailureTechnicalDetails technical={props.failureTechnical!} />
            </If>
            <If when={props.activitiesOmitted > 0}>
              <Text
                testID="document-timeline-omitted"
                class="w-full min-w-0 text-xs text-muted-foreground"
              >
                {props.activitiesOmitted === 1
                  ? t("documentTranslation.aiTimeline.details.omittedOne")
                  : t("documentTranslation.aiTimeline.details.omittedMany", {
                      count: props.activitiesOmitted,
                    })}
              </Text>
            </If>
            <Each of={props.activities} key={(activity) => activity.id}>
              {(activity) => (
                <If
                  when={activityLong(activity())}
                  else={
                    <Text class="w-full min-w-0 font-mono text-xs text-foreground">
                      {activityLine(activity())}
                    </Text>
                  }
                >
                  <Text class="w-full min-w-0 font-mono text-xs text-foreground">
                    <Each of={activitySpans(activity())} key={(span) => span.id}>
                      {(span) => <Text>{span().text}</Text>}
                    </Each>
                  </Text>
                </If>
              )}
            </Each>
          </View>
        </If>
      </View>
    </View>
  );
}
