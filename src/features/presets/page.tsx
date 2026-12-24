import {
  batch,
  cleanup,
  createMotion,
  Scroll,
  setAccessibilityFocus,
  signal,
  Text,
  View,
  type InputRef,
  type ViewRef,
} from "nsh";
import { t } from "nsh/i18n";
import type { NavigationLeaveGuard } from "../../components/layout/navigation-leave-guard";
import {
  contentBodyClass,
  contentHeaderClass,
  isCompactPageLayout,
} from "../../components/layout/page-surface";
import { motion } from "../../components/motion";
import { Avatar } from "../../components/ui/avatar";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { ConfirmDialog } from "../../components/ui/dialog";
import { Icon } from "../../components/ui/icon";
import { Switch } from "../../components/ui/switch";
import { toast } from "../../components/ui/toast";
import { modelsStore } from "../models/store";
import { AddPresetDialog } from "./add-preset-dialog";
import { deepLUsageStore } from "./deepl-usage";
import {
  cloneDraft,
  createDraftFromPreset,
  createEmptyDraft,
  draftToSaveInput,
  isDraftDirty,
  type PresetDraft,
} from "./draft";
import { PresetEditor, type FocusableEditorField, type PresetCredentialKind } from "./editor";
import { presetChannelMark, readAvailableModelChoices, summarizePreset } from "./model-choices";
import { PresetMark } from "./preset-mark";
import type { TemplateEditableField } from "./prompt-templates";
import { dismissSkippedNotice, skippedNoticeDismissed } from "./skipped-notice";
import { presetsStore } from "./store";
import {
  PresetsStoreError,
  type PresetEngine,
  type PresetValidationField,
  type TranslationPreset,
} from "./types";

export interface PresetsSectionProps {
  onRegisterLeaveGuard?: (guard: NavigationLeaveGuard) => () => void;
  onRegisterResetToList?: (reset: () => void) => () => void;
  onNavigateToModels?: () => void;
}

function engineLabel(kind: PresetEngine["kind"]): string {
  switch (kind) {
    case "ai":
      return t("presets.engine.ai");
    case "deepl":
      return t("presets.engine.deepl");
    case "deeplx":
      return t("presets.engine.deeplx");
    case "google-cloud":
      return t("presets.engine.googleCloud");
    case "google-web":
      return t("presets.engine.googleWeb");
  }
}

function PresetsListView(props: {
  compact: boolean;
  records: readonly TranslationPreset[];
  isReady: boolean;
  isLoading: boolean;
  loadError: string | null;
  skippedNotice: string | null;
  mutating: boolean;
  toggleError: string | null;
  onAdd: (trigger: ViewRef | null) => void;
  onSelectPreset: (id: string) => void;
  onTogglePreset: (id: string, checked: boolean) => void;
  onDismissSkipped: () => void;
  onRetry: () => void;
  onHeaderAddRef: (node: ViewRef | null) => void;
  onEmptyAddRef: (node: ViewRef | null) => void;
  onRowRef: (id: string, node: ViewRef | null) => void;
}) {
  const entrance = createMotion({ enter: motion.pageEnter });
  let headerAddRef: ViewRef | null = null;
  let emptyAddRef: ViewRef | null = null;

  cleanup(() => {
    props.onHeaderAddRef(null);
    props.onEmptyAddRef(null);
  });

  return (
    <View class="min-w-0 flex-1 bg-background">
      <View class="shrink-0">
        <View class={contentHeaderClass(props.compact)}>
          <View class="min-w-0 flex-1 flex-row items-center gap-2">
            <Text
              role="header"
              class="min-w-0 shrink truncate text-lg font-semibold text-foreground"
            >
              {t("integrations.sections.presets")}
            </Text>
            <If when={props.records.length > 0}>
              <Badge label={String(props.records.length)} tone="neutral" pill />
            </If>
          </View>
          <If when={props.isReady && props.records.length > 0}>
            <Button
              testID="add-preset-button"
              ref={(node) => {
                headerAddRef = node;
                props.onHeaderAddRef(node);
              }}
              variant="primary"
              size="sm"
              disabled={props.mutating}
              accessibilityLabel={t("presets.action.add")}
              onPress={() => props.onAdd(headerAddRef)}
              class="shrink-0"
            >
              <Icon name="plus" tone="primary-foreground" class="size-3.5" />
              <Text class="text-sm font-medium text-primary-foreground">
                {t("presets.action.add")}
              </Text>
            </Button>
          </If>
        </View>
      </View>

      <Scroll class="min-h-0 flex-1">
        <View class={contentBodyClass(props.compact)}>
          <View style={entrance.style} class="gap-4">
            <If when={props.skippedNotice !== null}>
              <View class="flex-row items-start gap-2 rounded-xl border border-border bg-surface-subtle px-3.5 py-2.5">
                <Text
                  testID="presets-skipped-notice"
                  class="min-w-0 flex-1 py-0.5 text-xs text-muted-foreground"
                >
                  {props.skippedNotice}
                </Text>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  class="shrink-0"
                  tooltip={t("presets.list.dismissSkippedNotice")}
                  accessibilityLabel={t("presets.list.dismissSkippedNotice")}
                  onPress={() => props.onDismissSkipped()}
                >
                  <Icon name="close" tone="muted-foreground" class="size-3.5" />
                </Button>
              </View>
            </If>

            <If
              when={props.isLoading}
              else={
                <If
                  when={Boolean(props.loadError)}
                  else={
                    <If
                      when={props.records.length > 0}
                      else={
                        <Card
                          testID="presets-empty"
                          class={
                            props.compact ? "items-center gap-4 p-5" : "items-center gap-5 p-8"
                          }
                        >
                          <View class="size-16 items-center justify-center rounded-2xl bg-muted">
                            <Icon
                              name="mdi:list-box-outline"
                              tone="muted-foreground"
                              class="size-7"
                            />
                          </View>
                          <Text
                            role="header"
                            class="text-center text-lg font-semibold text-card-foreground"
                          >
                            {t("presets.list.empty")}
                          </Text>
                          <If when={props.isReady}>
                            <Button
                              testID="empty-add-preset-button"
                              ref={(node) => {
                                emptyAddRef = node;
                                props.onEmptyAddRef(node);
                              }}
                              variant="primary"
                              size="md"
                              disabled={props.mutating}
                              accessibilityLabel={t("presets.action.add")}
                              onPress={() => props.onAdd(emptyAddRef)}
                            >
                              <Icon name="plus" tone="primary-foreground" class="size-4" />
                              <Text class="text-sm font-medium text-primary-foreground">
                                {t("presets.action.add")}
                              </Text>
                            </Button>
                          </If>
                        </Card>
                      }
                    >
                      <Card testID="presets-list" class={props.compact ? "gap-1 p-2" : "gap-1 p-3"}>
                        <Each of={props.records} key={(item) => item.id}>
                          {(preset, index) => {
                            const id = () => preset().id;
                            cleanup(() => props.onRowRef(id(), null));

                            return (
                              <>
                                <If when={index() > 0}>
                                  <View class="mx-2 my-1 h-px bg-border" />
                                </If>
                                <View
                                  testID={`preset-row-${id()}`}
                                  class={`flex-row items-center gap-1.5 rounded-xl pr-2 hover:bg-accent/60 active:bg-accent ${motion.navigationFeedback}`}
                                >
                                  <Button
                                    testID={`preset-item-${id()}`}
                                    ref={(node) => props.onRowRef(id(), node)}
                                    variant="ghost"
                                    size="row"
                                    accessibilityLabel={t("presets.list.itemLabel", {
                                      name: preset().name,
                                      status: preset().enabled
                                        ? t("presets.list.enabled")
                                        : t("presets.list.disabled"),
                                    })}
                                    onPress={() => props.onSelectPreset(id())}
                                    class="min-w-0 flex-1 py-2.5 pl-3 pr-2 hover:bg-transparent active:bg-transparent"
                                  >
                                    <Avatar
                                      size="md"
                                      accessibilityLabel=""
                                      fallback={
                                        <If
                                          when={presetChannelMark(preset()) !== null}
                                          else={
                                            <Icon
                                              name="mdi:list-box-outline"
                                              tone="muted-foreground"
                                              class="size-4"
                                            />
                                          }
                                        >
                                          <PresetMark
                                            testID="preset-item-mark"
                                            mark={() => presetChannelMark(preset())}
                                            class="size-4 shrink-0"
                                          />
                                        </If>
                                      }
                                    />
                                    <View class="min-w-0 flex-1 gap-0.5">
                                      <View class="flex-row items-center gap-2">
                                        <Text class="min-w-0 shrink truncate text-sm font-medium text-card-foreground">
                                          {preset().name}
                                        </Text>
                                        <Badge
                                          label={engineLabel(preset().engine.kind)}
                                          tone="neutral"
                                        />
                                      </View>
                                      <Text class="min-w-0 truncate text-xs text-muted-foreground">
                                        {summarizePreset(preset())}
                                      </Text>
                                    </View>
                                  </Button>

                                  <Switch
                                    testID={`preset-toggle-${id()}`}
                                    variant="inline"
                                    checked={preset().enabled}
                                    disabled={props.mutating}
                                    accessibilityLabel={t("presets.list.enableLabel", {
                                      name: preset().name,
                                    })}
                                    onChange={(checked) => props.onTogglePreset(id(), checked)}
                                  />

                                  <Button
                                    testID={`preset-open-${id()}`}
                                    variant="ghost"
                                    size="icon-sm"
                                    tooltip={t("presets.list.configureLabel", {
                                      name: preset().name,
                                    })}
                                    accessibilityLabel={t("presets.list.configureLabel", {
                                      name: preset().name,
                                    })}
                                    onPress={() => props.onSelectPreset(id())}
                                  >
                                    <Icon
                                      name="chevron-right"
                                      tone="muted-foreground"
                                      class="size-3.5"
                                    />
                                  </Button>
                                </View>
                              </>
                            );
                          }}
                        </Each>
                      </Card>
                    </If>
                  }
                >
                  <Card class={props.compact ? "gap-3 p-4" : "gap-3 p-6"}>
                    <Text role="alert" class="text-sm text-destructive-ink">
                      {props.loadError}
                    </Text>
                    <View class="flex-row">
                      <Button
                        testID="presets-retry-button"
                        size="sm"
                        variant="outline"
                        label={t("common.retry")}
                        onPress={() => props.onRetry()}
                      />
                    </View>
                  </Card>
                </If>
              }
            >
              <View class="px-1 py-2">
                <Text class="text-sm text-muted-foreground">{t("presets.list.loading")}</Text>
              </View>
            </If>

            <If when={props.toggleError !== null}>
              <Text role="alert" class="px-1 text-sm text-destructive-ink">
                {props.toggleError}
              </Text>
            </If>
          </View>
        </View>
      </Scroll>
    </View>
  );
}

export function PresetsSection(props: PresetsSectionProps) {
  if (presetsStore.status().kind === "idle") {
    void presetsStore.load();
  }

  const compact = isCompactPageLayout;
  const selectedIdSignal = signal<string | null>(null);
  const selectedTemplateIdSignal = signal<string | null>(null);
  const draftSignal = signal<PresetDraft | null>(null);
  const baselineSignal = signal<PresetDraft | null>(null);
  const autoFocusNameSignal = signal<boolean>(false);
  const errorMessageSignal = signal<string | null>(null);
  const errorFieldSignal = signal<PresetValidationField | null>(null);
  const errorFallbackIndexSignal = signal<number | null>(null);
  const errorTemplateIdSignal = signal<string | null>(null);
  const toggleErrorSignal = signal<string | null>(null);
  const discardOpenSignal = signal<boolean>(false);
  const addDialogOpenSignal = signal<boolean>(false);
  const deleteTargetSignal = signal<{ id: string; name: string } | null>(null);
  const deleteErrorSignal = signal<string | null>(null);

  let nameInputRef: InputRef | null = null;
  let renameButtonRef: ViewRef | null = null;
  let deeplKeyInputRef: InputRef | null = null;
  let deeplxEndpointInputRef: InputRef | null = null;
  let deeplxTokenInputRef: InputRef | null = null;
  let googleCloudKeyInputRef: InputRef | null = null;
  let primaryModelRef: ViewRef | null = null;
  const fallbackRefs = new Map<number, ViewRef>();
  let deleteButtonRef: ViewRef | null = null;
  let headerAddButtonRef: ViewRef | null = null;
  let emptyAddButtonRef: ViewRef | null = null;
  let addDialogTriggerRef: ViewRef | null = null;

  let restoreAddDialogFocus = false;
  let discardKeepEditingRef: ViewRef | null = null;
  let deleteCancelRef: ViewRef | null = null;
  const presetRowRefs = new Map<string, ViewRef>();
  const templateFieldRefs = new Map<string, Partial<Record<TemplateEditableField, InputRef>>>();
  let pendingTemplateFocus: { templateId: string; field: TemplateEditableField } | null = null;
  let lastFocusedField: FocusableEditorField = { kind: "name" };
  let lastOpenedPresetId: string | null = null;
  let pendingDiscardAction: (() => void) | null = null;
  let restoreDiscardFocusOnClose = false;
  let pendingPostDeleteFocus:
    | { kind: "empty" }
    | { kind: "row"; id: string }
    | { kind: "deleteButton" }
    | null = null;

  const isDirty = () => {
    const current = draftSignal();
    const baseline = baselineSignal();
    if (!current || !baseline) return false;
    return isDraftDirty(current, baseline);
  };

  const focusNode = (node: ViewRef | InputRef | null | undefined) => {
    if (!node) return;
    node.focus();
    setAccessibilityFocus(node);
  };

  const restoreLastEditorFocus = () => {
    const target: FocusableEditorField = lastFocusedField;
    queueMicrotask(() => {
      switch (target.kind) {
        case "name":
          focusNode(nameInputRef ?? renameButtonRef);
          break;
        case "deeplKey":
          focusNode(deeplKeyInputRef);
          break;
        case "deeplxEndpoint":
          focusNode(deeplxEndpointInputRef);
          break;
        case "deeplxToken":
          focusNode(deeplxTokenInputRef);
          break;
        case "googleCloudKey":
          focusNode(googleCloudKeyInputRef);
          break;
        case "template":
          focusNode(templateFieldRefs.get(target.templateId)?.[target.field]);
          break;
      }
    });
  };

  const unregisterGuard = props.onRegisterLeaveGuard?.((proceed) => {
    if (presetsStore.mutating()) {
      return false;
    }
    if (!isDirty()) {
      return true;
    }
    pendingDiscardAction = proceed;
    discardOpenSignal.set(true);
    return false;
  });
  if (unregisterGuard) {
    cleanup(unregisterGuard);
  }

  const status = () => presetsStore.status();
  const isReady = () => status().kind === "ready";
  const isLoading = () => {
    const kind = status().kind;
    return kind === "idle" || kind === "loading";
  };
  const loadError = () => {
    const current = status();
    return current.kind === "error" ? current.message : null;
  };
  const skippedNotice = () => {
    const current = status();
    if (skippedNoticeDismissed() || current.kind !== "ready" || current.skippedCount === 0) {
      return null;
    }
    return current.skippedCount === 1
      ? t("presets.list.skippedOne")
      : t("presets.list.skippedMany", { count: current.skippedCount });
  };
  const modelChoices = () => readAvailableModelChoices();
  const modelsError = () => modelsStore.channelsError();

  const clearErrors = () => {
    errorMessageSignal.set(null);
    errorFieldSignal.set(null);
    errorFallbackIndexSignal.set(null);
    errorTemplateIdSignal.set(null);
    pendingTemplateFocus = null;
  };

  const closeDetail = () => {
    batch(() => {
      selectedIdSignal.set(null);
      selectedTemplateIdSignal.set(null);
      baselineSignal.set(null);
      draftSignal.set(null);
      autoFocusNameSignal.set(false);
      clearErrors();
    });
  };

  const focusListAfterReturn = (targetId: string | null) => {
    queueMicrotask(() => {
      focusNode(
        (targetId ? presetRowRefs.get(targetId) : null) ?? emptyAddButtonRef ?? headerAddButtonRef,
      );
    });
  };

  const focusField = (
    field: PresetValidationField | undefined,
    fallbackIndex?: number,
    templateId?: string,
  ) => {
    if (field === "primaryModel") {
      queueMicrotask(() => primaryModelRef?.focus());
      return;
    }
    if (field === "fallbackModel" && fallbackIndex !== undefined) {
      queueMicrotask(() => fallbackRefs.get(fallbackIndex)?.focus());
      return;
    }
    if (field === "deeplKey") {
      queueMicrotask(() => deeplKeyInputRef?.focus());
      return;
    }
    if (field === "deeplxEndpoint") {
      queueMicrotask(() => deeplxEndpointInputRef?.focus());
      return;
    }
    if (field === "deeplxToken") {
      queueMicrotask(() => deeplxTokenInputRef?.focus());
      return;
    }
    if (field === "googleCloudKey") {
      queueMicrotask(() => googleCloudKeyInputRef?.focus());
      return;
    }
    if (
      (field === "templateName" || field === "systemTemplate" || field === "userTemplate") &&
      templateId
    ) {
      const targetField: TemplateEditableField = field;
      if (selectedTemplateIdSignal() !== templateId) {
        pendingTemplateFocus = { templateId, field: targetField };
        selectedTemplateIdSignal.set(templateId);
      }
      queueMicrotask(() => {
        const node = templateFieldRefs.get(templateId)?.[targetField];
        if (node) {
          pendingTemplateFocus = null;
          node.focus();
        }
      });
      return;
    }
    if (field === "name" || !field) {
      queueMicrotask(() => nameInputRef?.focus());
    }
  };

  const applySavedRecord = (record: TranslationPreset) => {
    const nextDraft = createDraftFromPreset(record);
    const samePreset = selectedIdSignal() === record.id;
    if (!samePreset) {
      lastFocusedField = { kind: "name" };
    }
    const currentTpl = selectedTemplateIdSignal();
    const nextTemplates = record.engine.kind === "ai" ? record.engine.templates : [];
    const keepTpl =
      samePreset && currentTpl !== null && nextTemplates.some((tpl) => tpl.id === currentTpl);
    batch(() => {
      selectedIdSignal.set(record.id);
      selectedTemplateIdSignal.set(keepTpl ? currentTpl : (nextTemplates[0]?.id ?? null));
      baselineSignal.set(cloneDraft(nextDraft));
      draftSignal.set(nextDraft);
      autoFocusNameSignal.set(false);
      clearErrors();
    });
  };

  const guardNavigation = (action: () => void) => {
    if (presetsStore.mutating()) return;
    if (!isDirty()) {
      action();
      return;
    }
    pendingDiscardAction = action;
    discardOpenSignal.set(true);
  };

  const handleBackToList = () => {
    if (draftSignal() === null) return;
    const returnId = lastOpenedPresetId;
    guardNavigation(() => {
      closeDetail();
      focusListAfterReturn(returnId);
    });
  };

  const unregisterReset = props.onRegisterResetToList?.(handleBackToList);
  if (unregisterReset) {
    cleanup(unregisterReset);
  }

  const openFreshDraft = (engineKind: PresetEngine["kind"]) => {
    const empty = createEmptyDraft(engineKind);
    lastFocusedField = { kind: "name" };
    batch(() => {
      selectedIdSignal.set(null);
      selectedTemplateIdSignal.set(engineKind === "ai" ? (empty.templates[0]?.id ?? null) : null);
      baselineSignal.set(cloneDraft(empty));
      draftSignal.set(empty);
      autoFocusNameSignal.set(true);
      clearErrors();
    });
    queueMicrotask(() => nameInputRef?.focus());
  };

  // The picker opens before a draft exists, so the editor behind it stays untouched.
  const openAddDialog = (trigger: ViewRef | null) => {
    if (!isReady() || presetsStore.mutating()) return;
    addDialogTriggerRef = trigger;
    restoreAddDialogFocus = true;
    addDialogOpenSignal.set(true);
  };

  const closeAddDialog = () => {
    if (restoreAddDialogFocus) {
      restoreAddDialogFocus = false;
      focusNode(addDialogTriggerRef);
    }
  };

  const selectPresetType = (engineKind: PresetEngine["kind"]) => {
    restoreAddDialogFocus = false;
    addDialogOpenSignal.set(false);
    guardNavigation(() => openFreshDraft(engineKind));
  };

  const selectSavedPreset = (id: string) => {
    if (presetsStore.mutating()) return;
    const target = presetsStore.records().find((item) => item.id === id);
    if (!target) return;
    lastOpenedPresetId = id;
    guardNavigation(() => applySavedRecord(target));
  };

  const handleTogglePreset = async (id: string, enabled: boolean) => {
    if (presetsStore.mutating()) return;
    toggleErrorSignal.set(null);
    try {
      await presetsStore.setEnabled(id, enabled);
    } catch (error) {
      const detail =
        error instanceof PresetsStoreError && error.cause instanceof Error
          ? error.cause.message
          : error instanceof Error
            ? error.message
            : String(error);
      const message =
        error instanceof PresetsStoreError
          ? error.message
          : t("presets.error.storageWriteFailed", { detail });
      toggleErrorSignal.set(message);
      toast.error(message);
    }
  };

  const readSavedPresetCredential = async (kind: PresetCredentialKind): Promise<string | null> => {
    const sourceId = draftSignal()?.sourceId ?? null;
    if (sourceId === null) return null;
    if (kind === "deeplx") {
      const record = presetsStore.records().find((item) => item.id === sourceId);
      const ref = record?.engine.kind === "deeplx" ? record.engine.credentialRef : null;
      return presetsStore.readDeepLXToken(ref);
    }
    return kind === "deepl"
      ? presetsStore.readDeepLCredential(sourceId)
      : presetsStore.readGoogleCloudCredential(sourceId);
  };

  const updateDraft = (patch: Partial<PresetDraft>) => {
    const current = draftSignal();
    if (!current) return;
    batch(() => {
      draftSignal.set({ ...current, ...patch });
      if (errorMessageSignal() !== null) {
        clearErrors();
      }
    });
  };

  const handleSave = async () => {
    const current = draftSignal();
    if (!current || presetsStore.mutating()) return;
    clearErrors();
    try {
      const saved = await presetsStore.save(draftToSaveInput(current));
      if (current.engineKind === "deepl" && current.deepLApiKey.trim().length > 0) {
        void deepLUsageStore.reload(saved.id);
      }
      lastOpenedPresetId = saved.id;
      applySavedRecord(saved);
      toast.success(t("presets.editor.saved"));
    } catch (error) {
      if (error instanceof PresetsStoreError) {
        errorMessageSignal.set(error.message);
        errorFieldSignal.set(error.field ?? null);
        errorFallbackIndexSignal.set(error.fallbackIndex ?? null);
        errorTemplateIdSignal.set(error.templateId ?? null);
        focusField(error.field, error.fallbackIndex, error.templateId);
        return;
      }
      errorMessageSignal.set(error instanceof Error ? error.message : String(error));
      errorFieldSignal.set(null);
      errorFallbackIndexSignal.set(null);
      errorTemplateIdSignal.set(null);
    }
  };

  // The title persists on its own, so a rename never waits for the form's save.
  const renamePreset = async (name: string) => {
    const current = draftSignal();
    if (!current || current.sourceId === null) return;
    const updated = await presetsStore.rename(current.sourceId, name);
    batch(() => {
      const latest = draftSignal();
      const baseline = baselineSignal();
      if (latest && latest.sourceId === updated.id) {
        draftSignal.set({ ...latest, name: updated.name });
      }
      if (baseline && baseline.sourceId === updated.id) {
        baselineSignal.set({ ...baseline, name: updated.name });
      }
    });
  };

  const handleCancel = () => {
    const current = draftSignal();
    if (!current || presetsStore.mutating()) return;
    const resetDraft = () => {
      clearErrors();
      if (current.sourceId === null) {
        closeDetail();
        focusListAfterReturn(lastOpenedPresetId);
        return;
      }
      const baseline = baselineSignal();
      if (baseline) {
        const currentTpl = selectedTemplateIdSignal();
        const keepTpl =
          currentTpl !== null && baseline.templates.some((tpl) => tpl.id === currentTpl);
        batch(() => {
          selectedTemplateIdSignal.set(keepTpl ? currentTpl : (baseline.templates[0]?.id ?? null));
          draftSignal.set(cloneDraft(baseline));
        });
      }
    };
    guardNavigation(resetDraft);
  };

  const handleManageModels = () => {
    if (presetsStore.mutating()) return;
    props.onNavigateToModels?.();
  };

  const cancelDiscardPrompt = () => {
    pendingDiscardAction = null;
    discardOpenSignal.set(false);
  };

  const confirmDiscardPrompt = () => {
    const action = pendingDiscardAction;
    pendingDiscardAction = null;
    restoreDiscardFocusOnClose = false;
    discardOpenSignal.set(false);
    action?.();
  };

  const openDeleteDialog = () => {
    const current = draftSignal();
    if (!current || !current.sourceId || presetsStore.mutating()) return;
    const saved = presetsStore.records().find((item) => item.id === current.sourceId);
    const displayName = saved?.name ?? (current.name.trim() || t("presets.editor.untitled"));
    batch(() => {
      deleteErrorSignal.set(null);
      deleteTargetSignal.set({ id: current.sourceId!, name: displayName });
    });
  };

  const closeDeleteDialog = () => {
    if (presetsStore.mutating()) return;
    batch(() => {
      deleteErrorSignal.set(null);
      deleteTargetSignal.set(null);
    });
  };

  const confirmDelete = async () => {
    const target = deleteTargetSignal();
    if (!target || presetsStore.mutating()) return;
    deleteErrorSignal.set(null);
    const recordsBefore = presetsStore.records();
    const deletedIndex = recordsBefore.findIndex((item) => item.id === target.id);

    try {
      await presetsStore.remove(target.id);
      deepLUsageStore.forget(target.id);
      const remaining = presetsStore.records();
      if (remaining.length === 0) {
        lastOpenedPresetId = null;
        pendingPostDeleteFocus = { kind: "empty" };
      } else {
        const nextIndex = deletedIndex >= 0 ? Math.min(deletedIndex, remaining.length - 1) : 0;
        const nextPreset = remaining[nextIndex]!;
        lastOpenedPresetId = nextPreset.id;
        pendingPostDeleteFocus = { kind: "row", id: nextPreset.id };
      }
      closeDetail();
      deleteTargetSignal.set(null);
      toast.success(t("presets.editor.deleted", { name: target.name }));
    } catch (error) {
      const detail =
        error instanceof PresetsStoreError && error.cause instanceof Error
          ? error.cause.message
          : error instanceof Error
            ? error.message
            : String(error);
      deleteErrorSignal.set(t("presets.delete.error", { detail }));
    }
  };

  const closeSkippedNotice = async () => {
    const saved = dismissSkippedNotice();
    if (!presetsStore.mutating()) focusNode(headerAddButtonRef);
    if (!(await saved)) toast.error(t("presets.list.dismissSkippedNoticeFailed"));
  };

  const breadcrumbRoot = () => ({
    label: t("integrations.sections.presets"),
    testID: "presets-breadcrumb-root",
    accessibilityLabel: t("presets.breadcrumbLabel"),
    onBack: handleBackToList,
  });

  return (
    <>
      <If
        when={draftSignal() !== null}
        else={
          <PresetsListView
            compact={compact()}
            records={presetsStore.records()}
            isReady={isReady()}
            isLoading={isLoading()}
            loadError={loadError()}
            skippedNotice={skippedNotice()}
            mutating={presetsStore.mutating()}
            toggleError={toggleErrorSignal()}
            onAdd={openAddDialog}
            onSelectPreset={selectSavedPreset}
            onTogglePreset={(id, checked) => void handleTogglePreset(id, checked)}
            onDismissSkipped={() => void closeSkippedNotice()}
            onRetry={() => void presetsStore.load()}
            onHeaderAddRef={(node) => {
              headerAddButtonRef = node;
            }}
            onEmptyAddRef={(node) => {
              emptyAddButtonRef = node;
            }}
            onRowRef={(id, node) => {
              if (node) presetRowRefs.set(id, node);
              else presetRowRefs.delete(id);
            }}
          />
        }
      >
        <Each of={draftSignal() ? [draftSignal()!] : []} key={(item) => item.sourceId ?? "__new__"}>
          {(draftItem) => (
            <PresetEditor
              draft={draftItem()}
              dirty={isDirty()}
              saving={presetsStore.mutating()}
              selectedTemplateId={selectedTemplateIdSignal()}
              modelChoices={modelChoices()}
              modelsError={modelsError()}
              errorMessage={errorMessageSignal()}
              errorField={errorFieldSignal()}
              errorFallbackIndex={errorFallbackIndexSignal()}
              errorTemplateId={errorTemplateIdSignal()}
              autoFocusName={autoFocusNameSignal()}
              breadcrumbRoot={breadcrumbRoot()}
              onChange={(patch) => updateDraft(patch)}
              onReadSavedCredential={(kind) => readSavedPresetCredential(kind)}
              onRename={(name) => renamePreset(name)}
              onSelectTemplate={(templateId) => selectedTemplateIdSignal.set(templateId)}
              onSave={() => void handleSave()}
              onCancel={() => handleCancel()}
              onDelete={() => openDeleteDialog()}
              onManageModels={() => handleManageModels()}
              onNameRef={(node) => {
                nameInputRef = node;
              }}
              onRenameButtonRef={(node) => {
                renameButtonRef = node;
              }}
              onDeepLKeyRef={(node) => {
                deeplKeyInputRef = node;
              }}
              onDeepLXEndpointRef={(node) => {
                deeplxEndpointInputRef = node;
              }}
              onDeepLXTokenRef={(node) => {
                deeplxTokenInputRef = node;
              }}
              onGoogleCloudKeyRef={(node) => {
                googleCloudKeyInputRef = node;
              }}
              onPrimaryModelRef={(node) => {
                primaryModelRef = node;
              }}
              onFallbackRef={(index, node) => {
                if (node) {
                  fallbackRefs.set(index, node);
                } else {
                  fallbackRefs.delete(index);
                }
              }}
              onDeleteRef={(node) => {
                deleteButtonRef = node;
              }}
              onTemplateFieldRef={(templateId, field, node) => {
                const existing = templateFieldRefs.get(templateId) ?? {};
                existing[field] = node;
                templateFieldRefs.set(templateId, existing);
                if (
                  pendingTemplateFocus &&
                  pendingTemplateFocus.templateId === templateId &&
                  pendingTemplateFocus.field === field
                ) {
                  pendingTemplateFocus = null;
                  queueMicrotask(() => node.focus());
                }
              }}
              onClearTemplateRefs={(templateId) => {
                templateFieldRefs.delete(templateId);
              }}
              onFieldFocus={(target) => {
                lastFocusedField = target;
              }}
            />
          )}
        </Each>
      </If>

      <AddPresetDialog
        open={addDialogOpenSignal()}
        onOpenChange={(open) => {
          if (!open) addDialogOpenSignal.set(false);
        }}
        onSelect={(engineKind) => selectPresetType(engineKind)}
        onClose={() => closeAddDialog()}
      />

      <ConfirmDialog
        testID="preset-discard-dialog"
        cancelTestID="preset-discard-keep-editing"
        confirmTestID="preset-discard-confirm"
        open={discardOpenSignal()}
        title={t("presets.discard.title")}
        description={t("presets.discard.description")}
        cancelLabel={t("presets.discard.keepEditing")}
        confirmLabel={t("presets.discard.confirm")}
        cancelRef={(node) => {
          discardKeepEditingRef = node;
        }}
        onOpen={() => {
          restoreDiscardFocusOnClose = true;
          focusNode(discardKeepEditingRef);
        }}
        onClose={() => {
          if (restoreDiscardFocusOnClose) {
            restoreDiscardFocusOnClose = false;
            restoreLastEditorFocus();
          }
        }}
        onConfirm={() => confirmDiscardPrompt()}
        onOpenChange={(open) => {
          if (!open) {
            cancelDiscardPrompt();
          }
        }}
      />

      <ConfirmDialog
        testID="preset-delete-dialog"
        cancelTestID="preset-delete-cancel"
        confirmTestID="preset-delete-confirm"
        open={deleteTargetSignal() !== null}
        title={t("presets.delete.title")}
        description={t("presets.delete.description", {
          name: deleteTargetSignal()?.name ?? "",
        })}
        error={deleteErrorSignal()}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("common.delete")}
        confirmVariant="destructive"
        busy={presetsStore.mutating()}
        cancelRef={(node) => {
          deleteCancelRef = node;
        }}
        onOpen={() => {
          pendingPostDeleteFocus = { kind: "deleteButton" };
          focusNode(deleteCancelRef);
        }}
        onClose={() => {
          const target = pendingPostDeleteFocus;
          pendingPostDeleteFocus = null;
          if (!target) return;
          queueMicrotask(() => {
            if (target.kind === "empty") {
              focusNode(emptyAddButtonRef ?? headerAddButtonRef);
            } else if (target.kind === "row") {
              focusNode(presetRowRefs.get(target.id) ?? emptyAddButtonRef ?? headerAddButtonRef);
            } else {
              focusNode(deleteButtonRef);
            }
          });
        }}
        onConfirm={() => void confirmDelete()}
        onOpenChange={(open) => {
          if (!open) {
            closeDeleteDialog();
          }
        }}
      />
    </>
  );
}
