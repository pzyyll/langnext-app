import {
  cleanup,
  createMotion,
  Scroll,
  setAccessibilityFocus,
  signal,
  Text,
  View,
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
import { ReorderGrip } from "../../components/ui/reorder-grip";
import { Switch } from "../../components/ui/switch";
import { toast } from "../../components/ui/toast";
import { createVerticalReorder } from "../../components/vertical-reorder";
import type { ProviderChannel, ProviderTypeId } from "../../modules/ai/contracts/channel";
import { getProviderTypeLabel } from "../../modules/ai/ui/labels";
import { ProviderMark } from "../../modules/ai/ui/provider-mark";
import { providerSettingsRegistry } from "../../modules/ai/ui/registry";
import { AddChannelDialog } from "./add-channel-dialog";
import { createChannelDraft, type ChannelDraft } from "./channel-draft";
import { ChannelEditor } from "./editor/channel-editor";
import {
  loadModelsState,
  modelsStore,
  moveChannelTo,
  selectChannel,
  setEnabledFilter,
  toggleChannelEnabled,
} from "./store";

export interface ModelsSectionProps {
  onRegisterLeaveGuard?: (guard: NavigationLeaveGuard) => () => void;
  onRegisterResetToList?: (reset: () => void) => () => void;
}

function focusTarget(node: ViewRef | null | undefined) {
  if (!node) return;
  node.focus();
  setAccessibilityFocus(node);
}

function ChannelsList(props: {
  compact: boolean;
  channels: readonly ProviderChannel[];
  loading: boolean;
  error: string | null;
  onOpenChannel: (id: string) => void;
  onAddChannel: (source: "header" | "empty") => void;
  onRetry: () => void;
  onHeaderAddRef: (node: ViewRef | null) => void;
  onEmptyAddRef: (node: ViewRef | null) => void;
  onChannelItemRef: (id: string, node: ViewRef | null) => void;
}) {
  const entrance = createMotion({ enter: motion.pageEnter });
  const listError = signal<string | null>(null);
  const toggling = signal(false);
  const gripNodes = new Map<string, ViewRef>();

  cleanup(() => {
    props.onHeaderAddRef(null);
    props.onEmptyAddRef(null);
  });

  const order = () => props.channels.map((channel) => channel.id);
  const nameOf = (id: string) =>
    props.channels.find((channel) => channel.id === id)?.displayName ?? id;
  const providerLabel = (presetId: string) => getProviderTypeLabel(presetId) ?? presetId;
  const providerPresentation = (presetId: string) => providerSettingsRegistry.find(presetId);

  const reorder = createVerticalReorder({
    order,
    disabled: () => toggling(),
    beforeMove: () => listError.set(null),
    commit: async (id, target) => {
      try {
        await moveChannelTo(id, target);
        return true;
      } catch (error) {
        listError.set(error instanceof Error ? error.message : t("models.channels.reorderFailed"));
        return false;
      }
    },
  });

  const canReorder = () => props.channels.length > 1;
  const isBusy = () => toggling() || reorder.moving();

  const moveBy = async (id: string, delta: number, refocus: boolean) => {
    if ((await reorder.moveBy(id, delta)) && refocus) {
      queueMicrotask(() => gripNodes.get(id)?.focus());
    }
  };

  const handleToggleEnabled = async (id: string, checked: boolean) => {
    if (isBusy()) return;
    listError.set(null);
    toggling.set(true);
    try {
      await toggleChannelEnabled(id, checked);
    } catch (error) {
      const message = error instanceof Error ? error.message : t("models.error.channelStatus");
      listError.set(message);
      toast.error(message);
    } finally {
      toggling.set(false);
    }
  };

  const modelSummary = (channelId: string): string => {
    const channelModels = modelsStore.modelsForChannel(channelId);
    if (channelModels.length === 0) return t("models.model.empty");
    const enabled = channelModels.filter((model) => model.enabled).length;
    return t("models.channels.modelsSummary", { enabled, total: channelModels.length });
  };

  return (
    <View class="min-w-0 flex-1 bg-background">
      <View class="shrink-0">
        <View class={contentHeaderClass(props.compact)}>
          <View class="min-w-0 flex-1 flex-row items-center gap-2">
            <Text
              role="header"
              class="min-w-0 shrink truncate text-lg font-semibold text-foreground"
            >
              {t("integrations.sections.models")}
            </Text>
            <If when={props.channels.length > 0}>
              <Badge label={String(props.channels.length)} tone="neutral" pill />
            </If>
          </View>
          <If when={!props.loading && !props.error && props.channels.length > 0}>
            <Button
              testID="add-channel-button"
              ref={(node) => props.onHeaderAddRef(node)}
              variant="primary"
              size="sm"
              accessibilityLabel={t("models.channel.add")}
              onPress={() => props.onAddChannel("header")}
              class="shrink-0"
            >
              <Icon name="plus" tone="primary-foreground" class="size-3.5" />
              <Text class="text-sm font-medium text-primary-foreground">
                {t("models.channel.add")}
              </Text>
            </Button>
          </If>
        </View>
      </View>

      <Scroll class="min-h-0 flex-1">
        <View class={contentBodyClass(props.compact)}>
          <View style={entrance.style} class="gap-4">
            <If
              when={props.loading && props.channels.length === 0}
              else={
                <If
                  when={Boolean(props.error) && props.channels.length === 0}
                  else={
                    <If
                      when={props.channels.length > 0}
                      else={
                        <Card
                          testID="models-empty"
                          class={
                            props.compact ? "items-center gap-4 p-5" : "items-center gap-5 p-8"
                          }
                        >
                          <View class="size-16 items-center justify-center rounded-2xl bg-muted">
                            <Icon name="cube-outline" tone="muted-foreground" class="size-7" />
                          </View>
                          <Text
                            role="header"
                            class="text-center text-lg font-semibold text-card-foreground"
                          >
                            {t("models.channels.empty")}
                          </Text>
                          <Button
                            testID="empty-add-channel-button"
                            ref={(node) => props.onEmptyAddRef(node)}
                            variant="primary"
                            size="md"
                            accessibilityLabel={t("models.channel.add")}
                            onPress={() => props.onAddChannel("empty")}
                          >
                            <Icon name="plus" tone="primary-foreground" class="size-4" />
                            <Text class="text-sm font-medium text-primary-foreground">
                              {t("models.channel.add")}
                            </Text>
                          </Button>
                        </Card>
                      }
                    >
                      <Card
                        testID="channels-list"
                        class={props.compact ? "gap-1 p-2" : "gap-1 p-3"}
                      >
                        <Each of={props.channels} key={(channel) => channel.id}>
                          {(channel, index) => {
                            const id = () => channel().id;
                            const presentation = () => providerPresentation(channel().presetId);
                            cleanup(() => {
                              reorder.forget(id());
                              gripNodes.delete(id());
                              props.onChannelItemRef(id(), null);
                            });

                            return (
                              <>
                                <If when={index() > 0}>
                                  <View class="mx-2 my-1 h-px bg-border" />
                                </If>
                                <View
                                  testID={`channel-row-${id()}`}
                                  pan={reorder.canDrag() ? { y: reorder.offset(id()) } : undefined}
                                  onPanStart={(event) => reorder.start(id(), event.origin.y)}
                                  onTouchMove={(event) => reorder.track(id(), event.pageY)}
                                  onMouseMove={(event) => {
                                    if (event.pressedButton !== null) {
                                      reorder.track(id(), event.pagePosition.y);
                                    }
                                  }}
                                  onPanEnd={(event) => void reorder.end(id(), event)}
                                  onLayout={({ bounds }) =>
                                    reorder.setSlot(id(), bounds.origin.y, bounds.size.height)
                                  }
                                  // Native pan and settle translate the row without JS frames.
                                  style={{ translate: [0, reorder.offset(id())] }}
                                  class={`group flex-row items-center gap-1.5 rounded-lg border pr-2 ${motion.navigationFeedback} ${
                                    reorder.dragging() === id()
                                      ? "z-10 cursor-grabbing border-primary bg-card"
                                      : "border-transparent hover:bg-accent/60 active:bg-accent"
                                  }`}
                                >
                                  <Button
                                    testID={`channel-item-${id()}`}
                                    ref={(node) => props.onChannelItemRef(id(), node)}
                                    variant="ghost"
                                    size="row"
                                    accessibilityLabel={t("models.channels.itemLabel", {
                                      name: channel().displayName,
                                      provider: providerLabel(channel().presetId),
                                      status: channel().enabled
                                        ? t("models.channel.enabled")
                                        : t("models.filter.disabled"),
                                    })}
                                    onPress={() => props.onOpenChannel(id())}
                                    class="min-w-0 flex-1 py-2.5 pl-3 pr-2 hover:bg-transparent active:bg-transparent"
                                  >
                                    <Avatar
                                      size="md"
                                      accessibilityLabel=""
                                      fallback={
                                        presentation() !== null ? (
                                          <ProviderMark
                                            presentation={presentation()!}
                                            class="size-4"
                                          />
                                        ) : (
                                          <Icon
                                            name="cube-outline"
                                            tone="muted-foreground"
                                            class="size-4"
                                          />
                                        )
                                      }
                                    />
                                    <View class="min-w-0 flex-1 gap-0.5">
                                      <View class="flex-row items-center gap-2">
                                        <Text class="min-w-0 shrink truncate text-sm font-medium text-card-foreground">
                                          {channel().displayName}
                                        </Text>
                                        <Badge
                                          label={providerLabel(channel().presetId)}
                                          tone="neutral"
                                        />
                                      </View>
                                      <Text class="min-w-0 truncate text-xs text-muted-foreground">
                                        {modelSummary(id())}
                                      </Text>
                                    </View>
                                  </Button>

                                  <If when={canReorder()}>
                                    <ReorderGrip
                                      testID={`channel-grip-${id()}`}
                                      name={nameOf(id())}
                                      onFocus={() => gripNodes.get(id())?.focus()}
                                      onMove={(delta, refocus) => void moveBy(id(), delta, refocus)}
                                      ref={(node) => {
                                        gripNodes.set(id(), node);
                                      }}
                                      class={`${motion.tooltip} ${
                                        reorder.dragging() === id()
                                          ? "opacity-100"
                                          : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                                      }`}
                                    />
                                  </If>

                                  <Switch
                                    testID={`channel-toggle-${id()}`}
                                    variant="inline"
                                    checked={channel().enabled}
                                    disabled={isBusy()}
                                    accessibilityLabel={t("models.channels.enableLabel", {
                                      name: channel().displayName,
                                    })}
                                    onChange={(checked) => void handleToggleEnabled(id(), checked)}
                                  />

                                  <Button
                                    testID={`channel-open-${id()}`}
                                    variant="ghost"
                                    size="icon-sm"
                                    tooltip={t("models.channels.configureLabel", {
                                      name: channel().displayName,
                                    })}
                                    accessibilityLabel={t("models.channels.configureLabel", {
                                      name: channel().displayName,
                                    })}
                                    onPress={() => props.onOpenChannel(id())}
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
                      {props.error}
                    </Text>
                    <View class="flex-row">
                      <Button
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
                <Text class="text-sm text-muted-foreground">{t("models.channels.loading")}</Text>
              </View>
            </If>

            <If when={listError() !== null}>
              <Text
                testID="channels-reorder-error"
                role="alert"
                class="px-1 text-sm text-destructive-ink"
              >
                {listError()}
              </Text>
            </If>
          </View>
        </View>
      </Scroll>
    </View>
  );
}

export function ModelsSection(props: ModelsSectionProps) {
  const compact = isCompactPageLayout;
  const addChannelOpen = signal(false);
  const openedChannelId = signal<string | null>(null);
  const draft = signal<ChannelDraft | null>(null);
  const pendingDiscardAction = signal<{ run: () => void; onDiscardFocus?: () => void } | null>(
    null,
  );
  let abortDraftWork: (() => void) | null = null;
  let focusDraftName: (() => void) | null = null;
  let emptyAddNode: ViewRef | null = null;
  let headerAddNode: ViewRef | null = null;
  let discardCancelNode: ViewRef | null = null;
  let pickerReturnTarget: (() => ViewRef | null) | null = null;
  let pendingPostDiscardFocus: (() => void) | null = null;
  let discardedJustConfirmed = false;
  let lastOpenedChannelId: string | null = null;
  const channelItemNodes = new Map<string, ViewRef>();

  const activeChannel = () => {
    const id = openedChannelId();
    if (id === null) return null;
    return modelsStore.channels().find((channel) => channel.id === id) ?? null;
  };
  const detailOpen = () => draft() !== null || activeChannel() !== null;

  const focusListAfterReturn = (targetId: string | null) => {
    queueMicrotask(() => {
      focusTarget(
        (targetId ? channelItemNodes.get(targetId) : null) ?? emptyAddNode ?? headerAddNode,
      );
    });
  };

  if (props.onRegisterLeaveGuard) {
    const unregister = props.onRegisterLeaveGuard((proceed) => {
      if (draft() === null) return true;
      pendingDiscardAction.set({ run: proceed });
      return false;
    });
    cleanup(unregister);
  }

  const guardDraftLeave = (action: () => void, onDiscardFocus?: () => void) => {
    if (draft() === null) {
      action();
      return;
    }
    pendingDiscardAction.set({ run: action, onDiscardFocus });
  };

  const handleBackToList = () => {
    if (!detailOpen()) return;
    const returnId = lastOpenedChannelId;
    guardDraftLeave(
      () => {
        openedChannelId.set(null);
        focusListAfterReturn(returnId);
      },
      () => focusListAfterReturn(returnId),
    );
  };

  if (props.onRegisterResetToList) {
    const unregister = props.onRegisterResetToList(handleBackToList);
    cleanup(unregister);
  }

  const registerDraftAbort = (abort: () => void) => {
    abortDraftWork = abort;
    return () => {
      if (abortDraftWork === abort) abortDraftWork = null;
    };
  };

  const registerDraftFocus = (focus: () => void) => {
    focusDraftName = focus;
    return () => {
      if (focusDraftName === focus) focusDraftName = null;
    };
  };

  const confirmDiscardDraft = () => {
    const pending = pendingDiscardAction();
    discardedJustConfirmed = true;
    pendingPostDiscardFocus = pending?.onDiscardFocus ?? null;
    pendingDiscardAction.set(null);
    abortDraftWork?.();
    draft()?.dispose();
    draft.set(null);
    pending?.run();
  };

  const handleSelectPreset = (providerTypeId: ProviderTypeId) => {
    pickerReturnTarget = null;
    pendingDiscardAction.set(null);
    draft.set(createChannelDraft(providerTypeId));
    addChannelOpen.set(false);
  };

  const handleOpenChannel = (id: string) => {
    lastOpenedChannelId = id;
    selectChannel(id);
    openedChannelId.set(id);
  };

  const handleCancelDraft = () => {
    const returnId = lastOpenedChannelId;
    guardDraftLeave(
      () => {
        openedChannelId.set(null);
        focusListAfterReturn(returnId);
      },
      () => focusListAfterReturn(returnId),
    );
  };

  const handleChannelDeleted = () => {
    const remaining = modelsStore.channels();
    const nextId = remaining[0]?.id ?? null;
    lastOpenedChannelId = nextId;
    openedChannelId.set(null);
    focusListAfterReturn(nextId);
  };

  const handleOpenAddChannel = (source: "header" | "empty") => {
    const getTrigger = () => (source === "empty" ? emptyAddNode : headerAddNode);
    guardDraftLeave(() => {
      pickerReturnTarget = getTrigger;
      addChannelOpen.set(true);
    });
  };

  const breadcrumbRoot = () => ({
    label: t("integrations.sections.models"),
    testID: "models-breadcrumb-root",
    accessibilityLabel: t("models.breadcrumbLabel"),
    onBack: handleBackToList,
  });

  return (
    <>
      <If
        when={detailOpen()}
        else={
          <ChannelsList
            compact={compact()}
            channels={modelsStore.channels()}
            loading={modelsStore.channelsLoading()}
            error={modelsStore.channelsError()}
            onOpenChannel={handleOpenChannel}
            onAddChannel={handleOpenAddChannel}
            onRetry={() => void loadModelsState()}
            onHeaderAddRef={(node) => {
              headerAddNode = node;
            }}
            onEmptyAddRef={(node) => {
              emptyAddNode = node;
            }}
            onChannelItemRef={(id, node) => {
              if (node) channelItemNodes.set(id, node);
              else channelItemNodes.delete(id);
            }}
          />
        }
      >
        <If
          when={draft()}
          else={
            <If when={activeChannel()}>
              {(channel) => (
                // Native inputs and editor state belong to one channel, not the shared detail pane.
                <Each of={[channel()]} key={(item) => item.id}>
                  {(active) => (
                    <ChannelEditor
                      mode="saved"
                      channel={active()}
                      models={modelsStore.modelsForChannel(active().id)}
                      enabledFilter={modelsStore.enabledFilter()}
                      breadcrumbRoot={breadcrumbRoot()}
                      onEnabledFilterChange={(filter) => void setEnabledFilter(filter)}
                      onDeleted={handleChannelDeleted}
                    />
                  )}
                </Each>
              )}
            </If>
          }
        >
          {(activeDraft) => (
            <ChannelEditor
              mode="draft"
              draft={activeDraft()}
              enabledFilter={modelsStore.enabledFilter()}
              breadcrumbRoot={breadcrumbRoot()}
              onEnabledFilterChange={(filter) => void setEnabledFilter(filter)}
              onDraftSaved={(saved) => {
                pendingDiscardAction.set(null);
                draft()?.dispose();
                draft.set(null);
                lastOpenedChannelId = saved.id;
                selectChannel(saved.id);
                openedChannelId.set(saved.id);
              }}
              onCancelDraft={handleCancelDraft}
              onRegisterAbort={registerDraftAbort}
              onRegisterDraftFocus={registerDraftFocus}
            />
          )}
        </If>
      </If>

      <AddChannelDialog
        open={addChannelOpen()}
        onOpenChange={(open) => addChannelOpen.set(open)}
        onSelect={handleSelectPreset}
        onClose={() => {
          if (pickerReturnTarget && draft() === null) {
            const target = pickerReturnTarget();
            pickerReturnTarget = null;
            focusTarget(target);
          } else {
            pickerReturnTarget = null;
          }
        }}
      />

      <ConfirmDialog
        testID="discard-draft-dialog"
        open={pendingDiscardAction() !== null}
        title={t("models.draft.discardTitle")}
        description={t("models.draft.discardDescription")}
        confirmLabel={t("models.draft.discardConfirm")}
        cancelRef={(node) => {
          discardCancelNode = node;
        }}
        onOpen={() => {
          discardedJustConfirmed = false;
          focusTarget(discardCancelNode);
        }}
        onClose={() => {
          if (discardedJustConfirmed) {
            discardedJustConfirmed = false;
            const fn = pendingPostDiscardFocus;
            pendingPostDiscardFocus = null;
            fn?.();
            return;
          }
          if (draft() !== null) {
            focusDraftName?.();
          }
        }}
        onOpenChange={(open) => {
          if (!open) pendingDiscardAction.set(null);
        }}
        onConfirm={confirmDiscardDraft}
      />
    </>
  );
}
