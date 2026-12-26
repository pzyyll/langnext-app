import {
  cleanup,
  createMotion,
  effect,
  Image,
  setAccessibilityFocus,
  signal,
  Storage,
  Text,
  untracked,
  View,
  type JSX,
  type ViewRef,
} from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import { motion } from "../../components/motion";
import { Avatar, type AvatarSize } from "../../components/ui/avatar";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, SectionHeading } from "../../components/ui/card";
import { ConfirmDialog } from "../../components/ui/dialog";
import { ChannelEmptyState } from "../../components/ui/empty-state";
import { Icon, type IconName } from "../../components/ui/icon";
import { InlineNotice } from "../../components/ui/inline-notice";
import { ReorderGrip } from "../../components/ui/reorder-grip";
import { Switch } from "../../components/ui/switch";
import { toast } from "../../components/ui/toast";
import { createVerticalReorder } from "../../components/vertical-reorder";
import type {
  CapabilityChannelDefinition,
  CapabilityId,
  ChannelActionControl,
  ChannelAudioHost,
  ChannelBinding,
  ChannelCollection,
  ChannelSaveDraft,
  ChannelSettingsHost,
  IntegrationRegistry,
  CredentialInput,
  CredentialRecord,
  ModelBindingStatus,
  ModelChoiceOption,
  ModelPurpose,
  ModelThinkingLevelStatus,
} from "../../framework/integrations";
import type { ChannelBindingHost } from "../../framework/integrations";
import { CapabilitySectionAddDialog } from "./capability-section-add-dialog";

type ErasedChannelDefinition = CapabilityChannelDefinition<unknown, unknown, unknown>;
type CredentialState = "unknown" | "readable" | "missing";

/** Configuration forms and read-only explanations both open from a channel row. */
function hasDetailView(definition: ErasedChannelDefinition | undefined): boolean {
  return (
    definition !== undefined && (definition.configurable || definition.detailsKey !== undefined)
  );
}

type SettingsCapabilityId = Exclude<CapabilityId, "document-translation">;

const EMPTY_ICONS: Record<SettingsCapabilityId, IconName> = {
  tts: "mdi:tts",
  ocr: "mdi:ocr",
  detect: "mdi:translate",
  dictionary: "mdi:book-open-variant-outline",
  wordbook: "mdi:book-open-variant-outline",
};

const SKIPPED_NOTICE_STORAGE_PREFIX = "settings.capabilities.skippedNoticeDismissed.";

function skippedNoticeStorageKey(capability: string): string {
  return `${SKIPPED_NOTICE_STORAGE_PREFIX}${capability}`;
}

function readDismissedSkippedCount(raw: string | null): number | null {
  if (raw === null) return null;
  const count = Number(raw);
  return Number.isInteger(count) && count > 0 ? count : null;
}

/** Domain titles and copy the shared host cannot infer from a definition. */
export interface CapabilitySectionLabels {
  titleKey: TranslationKey;
  addKey: TranslationKey;
  emptyKey: TranslationKey;
  priorityHintKey?: TranslationKey;
  /** Off when the order means something other than a primary and its backups. */
  showChannelRoles?: boolean;
}

/** Feature-owned services a definition's Settings or runtime hook can use. */
export interface CapabilitySectionHostServices {
  audio?: ChannelAudioHost;
  modelChoices?: () => readonly ModelChoiceOption[];
  resolveModelBinding?: (modelId: string, purpose: ModelPurpose) => ModelBindingStatus;
  resolveModelThinkingLevels?: (modelId: string) => ModelThinkingLevelStatus;
  onManageModels?: () => void;
}

export interface CapabilitySectionProps {
  capability: SettingsCapabilityId;
  testIdPrefix: string;
  registry: IntegrationRegistry;
  collection: ChannelCollection;
  labels: CapabilitySectionLabels;
  compact: boolean;
  selected: string | null;
  onSelect: (id: string | null) => void;
  extra?: () => JSX.Element;
  notice?: () => JSX.Element | null;
  hostServices?: CapabilitySectionHostServices;
  getAddButtonRef?: () => ViewRef | null;
  onRegisterAddTrigger?: (open: () => void) => () => void;
  onAddBusyChange?: (busy: boolean) => void;
  onDialogOpenChange?: (open: boolean) => void;
}

function focusTarget(node: ViewRef | null | undefined) {
  if (!node) return;
  node.focus();
  setAccessibilityFocus(node);
}

function ChannelAvatar(props: { definition: ErasedChannelDefinition; size?: AvatarSize }) {
  return (
    <Avatar
      size={props.size ?? "md"}
      accessibilityLabel=""
      fallback={
        <Image
          src={props.definition.icon}
          accessibilityElementsHidden={true}
          class="size-4 overflow-hidden"
        />
      }
    />
  );
}

function ChannelIdentity(props: {
  testIdPrefix: string;
  channelId: string;
  definition: ErasedChannelDefinition;
  name: string;
  role: "primary" | "backup" | null;
  summary: { text: string; toneClass: string };
}) {
  return (
    <>
      <ChannelAvatar definition={props.definition} />
      <View class="min-w-0 flex-1 gap-0.5">
        <View class="flex-row items-center gap-2">
          <Text class="min-w-0 shrink truncate text-sm font-medium text-card-foreground">
            {props.name}
          </Text>
          <If when={props.role !== null}>
            <Badge
              testID={`${props.testIdPrefix}-role-${props.channelId}`}
              label={t(`settings.capabilities.role.${props.role!}`)}
              tone={props.role === "primary" ? "primary" : "neutral"}
            />
          </If>
        </View>
        <Text
          testID={`${props.testIdPrefix}-summary-${props.channelId}`}
          class={`min-w-0 truncate text-xs ${props.summary.toneClass}`}
        >
          {props.summary.text}
        </Text>
      </View>
    </>
  );
}

function asConfig(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

interface CapabilityListProps {
  testIdPrefix: string;
  compact: boolean;
  collection: ChannelCollection;
  definitions: ReadonlyMap<string, ErasedChannelDefinition>;
  describeChannel: (id: string) => string;
  credentialStates: Record<string, CredentialState>;
  busy: boolean;
  listError: string | null;
  icon: IconName;
  emptyTitleKey: TranslationKey;
  priorityHintKey?: TranslationKey;
  showChannelRoles: boolean;
  extra?: () => JSX.Element;
  notice?: () => JSX.Element | null;
  showSkippedNotice: boolean;
  onDismissSkipped: () => void;
  onClearError: () => void;
  onSetError: (message: string) => void;
  onBusyChange: (busy: boolean) => void;
  onOpenChannel: (id: string) => void;
  onAddAvailableChannel: (id: string) => void;
  onFocusAddButton: () => void;
  /** Channel whose Remove control takes focus after an add; null when none is pending. */
  focusRemoveId: () => string | null;
  onFocusRemoveConsumed: () => void;
  onRowRef: (id: string, node: ViewRef | null) => void;
  onGripRef: (id: string, node: ViewRef | null) => void;
  onRowFocusRef: (id: string, node: ViewRef | null) => void;
  onFocusGrip: (id: string) => void;
  onFocusChannelFallback: (id: string) => void;
  onRemoveDialogOpenChange: (open: boolean) => void;
}

function CapabilityList(props: CapabilityListProps) {
  const entrance = createMotion({ enter: motion.pageEnter });
  const mutating = signal(false);
  const pendingRemove = signal<string | null>(null);
  const removeError = signal<string | null>(null);
  const removeRefs: Record<string, ViewRef> = {};
  let removeCancelNode: ViewRef | null = null;
  let pendingRemoveCloseFocus: (() => void) | null = null;

  cleanup(() => props.onBusyChange(false));
  effect(() => {
    const open = pendingRemove() !== null;
    untracked(() => props.onRemoveDialogOpenChange(open));
  });
  cleanup(() => props.onRemoveDialogOpenChange(false));

  // A static channel has no pressable row, so its Remove control takes focus after an add.
  effect(() => {
    const target = props.focusRemoveId();
    const rows = order();
    if (target === null || !rows.includes(target)) return;
    queueMicrotask(() => {
      const node = removeRefs[target];
      if (node === undefined) return;
      focusTarget(node);
      props.onFocusRemoveConsumed();
    });
  });

  const order = () => props.collection.order();
  const name = (id: string) => {
    const key = props.definitions.get(id)?.labelKey;
    return key === undefined ? id : t(key);
  };
  const enabledOrder = () => order().filter((id) => props.collection.isEnabled(id));
  const canReorder = () => order().length > 1;
  const reorder = createVerticalReorder({
    order,
    disabled: () => props.busy || mutating(),
    beforeMove: () => props.onClearError(),
    commit: async (id, target) => {
      const result = await props.collection.moveTo(id, target);
      if (!result.ok) props.onSetError(result.message);
      return result.ok;
    },
  });
  const isBusy = () => props.busy || mutating() || reorder.moving();
  effect(() => {
    const busy = mutating() || reorder.moving();
    untracked(() => props.onBusyChange(busy));
  });

  const channelRole = (id: string): "primary" | "backup" | null => {
    if (!props.showChannelRoles) return null;
    const position = enabledOrder().indexOf(id);
    if (position === -1) return null;
    return position === 0 ? "primary" : "backup";
  };

  const channelSummary = (id: string): { text: string; toneClass: string } => {
    const binding = props.collection.binding(id);
    if (binding === null || !binding.configured) {
      return { text: t("settings.capabilities.notConfigured"), toneClass: "text-muted-foreground" };
    }
    if (props.credentialStates[id] === "missing") {
      return {
        text: t("settings.capabilities.error.credentialUnreadable"),
        toneClass: "text-destructive-ink",
      };
    }
    const described = props.describeChannel(id);
    return {
      text: described.length > 0 ? described : t("settings.capabilities.configured"),
      toneClass: "text-muted-foreground",
    };
  };

  const handleToggle = async (id: string, nextEnabled: boolean) => {
    if (isBusy()) return;
    props.onClearError();
    mutating.set(true);
    try {
      const result = await props.collection.setEnabled(id, nextEnabled);
      if (!result.ok) props.onSetError(result.message);
    } finally {
      mutating.set(false);
    }
  };

  const nextFocusTargetAfterRemove = (previousOrder: readonly string[], removed: string) => {
    const index = previousOrder.indexOf(removed);
    const remaining = previousOrder.filter((item) => item !== removed);
    if (remaining.length === 0) return props.onFocusAddButton;
    const target = remaining[Math.min(Math.max(index, 0), remaining.length - 1)]!;
    return () => props.onFocusChannelFallback(target);
  };

  const performRemove = async (id: string, fromConfirmDialog: boolean): Promise<boolean> => {
    if (isBusy()) return false;
    const previousOrder = order();
    props.onClearError();
    removeError.set(null);
    mutating.set(true);
    try {
      const result = await props.collection.remove(id);
      if (!result.ok) {
        if (fromConfirmDialog) removeError.set(result.message);
        else props.onSetError(result.message);
        return false;
      }
      const nextFocus = nextFocusTargetAfterRemove(previousOrder, id);
      if (fromConfirmDialog) {
        pendingRemoveCloseFocus = nextFocus;
        pendingRemove.set(null);
      } else {
        queueMicrotask(nextFocus);
      }
      return true;
    } finally {
      mutating.set(false);
    }
  };

  const handleRequestRemove = (id: string) => {
    if (isBusy()) return;
    props.onClearError();
    removeError.set(null);
    if (props.collection.binding(id)?.configured === true) {
      pendingRemoveCloseFocus = () => focusTarget(removeRefs[id]);
      pendingRemove.set(id);
      return;
    }
    void performRemove(id, false);
  };

  const moveBy = async (id: string, delta: number, refocus: boolean) => {
    if ((await reorder.moveBy(id, delta)) && refocus) {
      queueMicrotask(() => props.onFocusGrip(id));
    }
  };

  const available = () => {
    // A failed load leaves the stored record untouched; never offer an action that would overwrite it.
    if (props.collection.loadError() !== null) return [];
    return props.collection
      .available()
      .map((id) => props.definitions.get(id))
      .filter((definition): definition is ErasedChannelDefinition => definition !== undefined);
  };

  return (
    <View
      // Runtime native entrance motion fades the channel list without fading the opaque background.
      style={entrance.style}
      class="gap-4"
    >
      <If
        when={
          props.collection.loadError() !== null ||
          props.showSkippedNotice ||
          props.notice !== undefined ||
          props.listError !== null
        }
      >
        <View class="gap-2">
          <If when={props.collection.loadError() !== null}>
            <InlineNotice
              testID={`${props.testIdPrefix}-load-error`}
              tone="destructive"
              message={props.collection.loadError()!.message}
            />
          </If>
          <If when={props.showSkippedNotice}>
            <InlineNotice
              testID={`${props.testIdPrefix}-skipped`}
              tone="warning"
              message={
                props.collection.skippedCount() === 1
                  ? t("settings.capabilities.skippedOne")
                  : t("settings.capabilities.skipped", {
                      count: props.collection.skippedCount(),
                    })
              }
              dismissLabel={t("settings.capabilities.dismissSkippedNotice")}
              onDismiss={props.onDismissSkipped}
            />
          </If>
          <If when={props.notice !== undefined}>{props.notice?.()}</If>
          <If when={props.listError !== null}>
            <InlineNotice
              testID={`${props.testIdPrefix}-list-error`}
              tone="destructive"
              message={props.listError ?? ""}
              onDismiss={props.onClearError}
            />
          </If>
        </View>
      </If>

      <If
        when={order().length > 0}
        else={
          <ChannelEmptyState
            testID={`${props.testIdPrefix}-empty`}
            icon={props.icon}
            title={t(props.emptyTitleKey)}
            choicesLabel={t("settings.capabilities.emptyChannels")}
            busy={props.busy}
            compact={props.compact}
            choices={available().map((definition) => ({
              id: definition.id,
              label: t(definition.labelKey),
              accessibilityLabel: t("settings.capabilities.emptyAdd", {
                name: t(definition.labelKey),
              }),
              testID: `${props.testIdPrefix}-empty-channel-${definition.id}`,
              leading: <ChannelAvatar definition={definition} size="sm" />,
              onPress: () => props.onAddAvailableChannel(definition.id),
            }))}
          />
        }
      >
        <Card
          testID={`${props.testIdPrefix}-card`}
          class={props.compact ? "gap-1 p-2" : "gap-1 p-3"}
        >
          <Each of={order()} key={(id) => id}>
            {(channelId, index) => {
              const id = () => channelId();
              const nameOf = () => name(id());
              cleanup(() => {
                reorder.forget(id());
                delete removeRefs[id()];
                props.onRowRef(id(), null);
                props.onGripRef(id(), null);
                props.onRowFocusRef(id(), null);
              });
              const configured = () => props.collection.binding(id())?.configured === true;
              const configurable = () => props.definitions.get(id())?.configurable === true;
              const opensDetails = () => hasDetailView(props.definitions.get(id()));
              const enabled = () => props.collection.isEnabled(id());
              const role = () => channelRole(id());
              const summary = () => channelSummary(id());
              const openLabel = () =>
                configurable()
                  ? t("settings.capabilities.configureLabel", { name: nameOf() })
                  : t("settings.capabilities.detailsLabel", { name: nameOf() });
              const rowLabel = () =>
                t("settings.capabilities.itemLabel", {
                  name: nameOf(),
                  status:
                    role() !== null
                      ? t(`settings.capabilities.role.${role()!}`)
                      : !enabled()
                        ? t("models.filter.disabled")
                        : configured()
                          ? t("settings.capabilities.configured")
                          : t("settings.capabilities.notConfigured"),
                });

              return (
                <>
                  <If when={index() > 0}>
                    <View class="mx-2 my-1 h-px bg-border" />
                  </If>
                  <View
                    testID={`${props.testIdPrefix}-row-${id()}`}
                    pan={reorder.canDrag() ? { y: reorder.offset(id()) } : undefined}
                    onPanStart={(event) => reorder.start(id(), event.origin.y)}
                    onTouchMove={(event) => reorder.track(id(), event.pageY)}
                    onMouseMove={(event) => {
                      if (event.pressedButton !== null) reorder.track(id(), event.pagePosition.y);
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
                    <If
                      when={opensDetails()}
                      else={
                        <View class="min-w-0 flex-1 flex-row items-center gap-2.5 rounded-xl py-2.5 pl-3 pr-2">
                          <If when={props.definitions.get(id())}>
                            {(definition) => (
                              <ChannelIdentity
                                testIdPrefix={props.testIdPrefix}
                                channelId={id()}
                                definition={definition()}
                                name={nameOf()}
                                role={role()}
                                summary={summary()}
                              />
                            )}
                          </If>
                        </View>
                      }
                    >
                      <Button
                        testID={`${props.testIdPrefix}-channel-${id()}`}
                        ref={(node) => props.onRowRef(id(), node)}
                        variant="ghost"
                        size="row"
                        accessibilityLabel={rowLabel()}
                        onPress={() => {
                          props.onClearError();
                          props.onOpenChannel(id());
                        }}
                        class="min-w-0 flex-1 py-2.5 pl-3 pr-2 hover:bg-transparent active:bg-transparent"
                      >
                        <If when={props.definitions.get(id())}>
                          {(definition) => (
                            <ChannelIdentity
                              testIdPrefix={props.testIdPrefix}
                              channelId={id()}
                              definition={definition()}
                              name={nameOf()}
                              role={role()}
                              summary={summary()}
                            />
                          )}
                        </If>
                      </Button>
                    </If>

                    <If when={canReorder()}>
                      <ReorderGrip
                        testID={`${props.testIdPrefix}-grip-${id()}`}
                        name={nameOf()}
                        onFocus={() => props.onFocusGrip(id())}
                        onMove={(delta, refocus) => void moveBy(id(), delta, refocus)}
                        ref={(node) => props.onGripRef(id(), node)}
                        class={`${motion.tooltip} ${
                          reorder.dragging() === id()
                            ? "opacity-100"
                            : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                        }`}
                      />
                    </If>

                    <Switch
                      testID={`${props.testIdPrefix}-toggle-${id()}`}
                      variant="inline"
                      checked={enabled()}
                      disabled={mutating() || props.busy || !configured()}
                      accessibilityLabel={t("settings.capabilities.enableLabel", {
                        name: nameOf(),
                      })}
                      tooltip={
                        !configured() ? t("settings.capabilities.configureBeforeEnable") : undefined
                      }
                      onChange={(checked) => void handleToggle(id(), checked)}
                    />

                    <Button
                      testID={`${props.testIdPrefix}-remove-${id()}`}
                      ref={(node) => {
                        removeRefs[id()] = node;
                        props.onRowFocusRef(id(), node);
                      }}
                      variant="destructive-ghost"
                      size="icon-sm"
                      disabled={isBusy()}
                      tooltip={t("settings.capabilities.removeLabel", { name: nameOf() })}
                      accessibilityLabel={t("settings.capabilities.removeLabel", {
                        name: nameOf(),
                      })}
                      onPress={() => handleRequestRemove(id())}
                    >
                      <Icon name="delete" tone="muted-foreground" class="size-3.5" />
                    </Button>

                    <If when={opensDetails()}>
                      <Button
                        testID={`${props.testIdPrefix}-open-${id()}`}
                        variant="ghost"
                        size="icon-sm"
                        tooltip={openLabel()}
                        accessibilityLabel={openLabel()}
                        onPress={() => {
                          props.onClearError();
                          props.onOpenChannel(id());
                        }}
                      >
                        <Icon name="chevron-right" tone="muted-foreground" class="size-3.5" />
                      </Button>
                    </If>
                  </View>
                </>
              );
            }}
          </Each>
        </Card>
      </If>

      <If when={props.extra !== undefined}>{props.extra?.()}</If>

      <ConfirmDialog
        testID={`${props.testIdPrefix}-remove-dialog`}
        open={pendingRemove() !== null}
        title={t("settings.capabilities.removeTitle")}
        description={
          pendingRemove() !== null
            ? t("settings.capabilities.removeDescription", { name: name(pendingRemove()!) })
            : ""
        }
        error={removeError()}
        confirmLabel={t("settings.capabilities.removeConfirm")}
        confirmVariant="destructive"
        busy={mutating()}
        confirmTestID={`${props.testIdPrefix}-remove-confirm`}
        cancelTestID={`${props.testIdPrefix}-remove-cancel`}
        cancelRef={(node) => {
          removeCancelNode = node;
        }}
        onOpen={() => {
          focusTarget(removeCancelNode);
        }}
        onClose={() => {
          removeError.set(null);
          const run = pendingRemoveCloseFocus;
          pendingRemoveCloseFocus = null;
          run?.();
        }}
        onOpenChange={(open) => {
          if (!open) pendingRemove.set(null);
        }}
        onConfirm={() => {
          const target = pendingRemove();
          if (target !== null) void performRemove(target, true);
        }}
      />
    </View>
  );
}

interface CapabilityDetailProps {
  channelId: string;
  definition: ErasedChannelDefinition;
  host: ChannelBindingHost;
  testIdPrefix: string;
  compact: boolean;
  hostServices: CapabilitySectionHostServices;
  onDialogOpenChange: (open: boolean) => void;
  /** Reports whether the drafts differ from the saved binding; null when the pane closes. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Optional status pill shown beside the heading. */
  headerBadge?: () => JSX.Element | null;
  /** Optional control pinned to the end of the heading row. */
  headerAction?: () => JSX.Element | null;
  /** Host-owned controls the pane renders after its action row. */
  footer?: () => JSX.Element;
}

/** Read-only explanation for a channel that needs no credentials or settings. */
function CapabilityInfoDetail(props: {
  definition: ErasedChannelDefinition;
  testIdPrefix: string;
  compact: boolean;
}) {
  const entrance = createMotion({ enter: motion.pageEnter });
  return (
    <View style={entrance.style} class="gap-4">
      <Card
        testID={`${props.testIdPrefix}-detail-card`}
        class={props.compact ? "gap-4 p-4" : "gap-5 p-6"}
      >
        <View class="min-w-0 flex-row items-center gap-3">
          <ChannelAvatar definition={props.definition} />
          <SectionHeading title={t(props.definition.labelKey)} />
        </View>
        <Text
          testID={`${props.testIdPrefix}-detail-disclosure`}
          class="text-sm text-muted-foreground"
        >
          {t(props.definition.detailsKey!)}
        </Text>
      </Card>
    </View>
  );
}

export function CapabilityDetail(props: CapabilityDetailProps) {
  const entrance = createMotion({ enter: motion.pageEnter });
  const initial = props.host.binding(props.channelId);
  const configDraft = signal<unknown>(initial?.config ?? props.definition.config.defaults());
  const credentialDraft = signal<CredentialRecord>({});
  const credentialAction = signal<"keep" | "clear">("keep");
  const credentialState = signal<CredentialState>("unknown");
  const previewBusy = signal(false);
  const actionControl = signal<ChannelActionControl | null>(null);
  const error = signal<string | null>(null);
  const saving = signal(false);
  let mounted = true;
  cleanup(() => {
    mounted = false;
    previewBusy.set(false);
  });

  const binding = () => props.host.binding(props.channelId);
  const automatic = () =>
    props.definition.settingsSave === "automatic" && props.definition.credential === null;
  const savedCredential = () => (binding()?.credentialRef ?? null) !== null;
  const credentialReadable = () => credentialState() === "readable";

  effect(() => {
    const ref = binding()?.credentialRef ?? null;
    if (ref === null) {
      untracked(() => credentialState.set("unknown"));
      return;
    }
    void props.host.readCredential(ref).then((record) => {
      if (!mounted) return;
      if ((props.host.binding(props.channelId)?.credentialRef ?? null) !== ref) return;
      credentialState.set(record === null ? "missing" : "readable");
    });
  });

  // A draft the user can still lose: config edited, a new key typed, or a key marked for removal.
  const draftDirty = () => {
    const saved = savedBinding().config;
    return (
      JSON.stringify(configDraft()) !== JSON.stringify(saved) ||
      Object.values(credentialDraft()).some((value) => value.trim().length > 0) ||
      credentialAction() === "clear"
    );
  };
  effect(() => {
    const dirty = draftDirty();
    untracked(() => props.onDirtyChange?.(dirty));
  });
  cleanup(() => props.onDirtyChange?.(false));

  /** Drops every draft edit, including a pending key replacement or removal. */
  const discardDraft = () => {
    if (saving() || previewBusy()) return;
    configDraft.set(savedBinding().config);
    credentialDraft.set({});
    credentialAction.set("keep");
    error.set(null);
  };

  const validate = () => {
    if (!props.definition.validate) return { ok: true as const };
    return props.definition.validate({
      config: configDraft() as never,
      credentialDraft: credentialDraft(),
      savedCredential: savedCredential(),
    });
  };

  const saveDraftValues = (): ChannelSaveDraft<unknown> => ({
    config: configDraft(),
    credentialDraft: credentialDraft(),
    savedBinding: savedBinding(),
    credentialReadable: credentialReadable(),
    resolveModelBinding: props.hostServices.resolveModelBinding,
    resolveModelThinkingLevels: props.hostServices.resolveModelThinkingLevels,
  });

  const saveAvailable = () => props.definition.saveAvailable?.(saveDraftValues()) ?? true;

  const save = async () => {
    if (saving() || previewBusy() || !saveAvailable()) return;
    const checked = validate();
    if (!checked.ok) {
      error.set(t(checked.key));
      return;
    }
    error.set(null);
    saving.set(true);
    const draft = credentialDraft();
    const hasDraft = Object.values(draft).some((value) => value.trim().length > 0);
    const credential: CredentialInput =
      credentialAction() === "clear"
        ? { mode: "clear" }
        : hasDraft
          ? { mode: "replace", value: draft }
          : { mode: "keep" };
    const draftValues = saveDraftValues();
    const configToSave = props.definition.sanitizeForSave
      ? props.definition.sanitizeForSave(draftValues)
      : draftValues.config;
    const result = await props.host.save(props.channelId, configToSave, credential);
    if (!mounted) return;
    saving.set(false);
    if (!result.ok) {
      error.set(result.message);
      return;
    }
    credentialDraft.set({});
    credentialAction.set("keep");
    configDraft.set(props.host.binding(props.channelId)?.config ?? configToSave);
    toast.success(t("settings.capabilities.saved"));
  };

  const savedBinding = (): ChannelBinding<unknown> => {
    const current = binding();
    if (current !== null) return current;
    return {
      enabled: false,
      configured: false,
      config: props.definition.config.defaults(),
      credentialRef: null,
    };
  };

  const draftBinding = (): ChannelBinding<unknown> => ({
    enabled: binding()?.enabled ?? false,
    configured: binding()?.configured ?? false,
    config: automatic() ? savedBinding().config : configDraft(),
    credentialRef: binding()?.credentialRef ?? null,
  });

  const settingsHost = (): ChannelSettingsHost => ({
    ...props.hostServices,
    onDialogOpenChange: props.onDialogOpenChange,
    onPreviewBusyChange: (busy) => previewBusy.set(busy),
    onActionControlChange: (control) => actionControl.set(control),
    readSavedCredential: () => props.host.readCredential(binding()?.credentialRef ?? null),
  });

  const saveConfig = async (patch: Partial<unknown>): Promise<boolean> => {
    if (!mounted || saving()) return false;
    const next = { ...asConfig(savedBinding().config), ...asConfig(patch) };
    error.set(null);
    saving.set(true);
    try {
      const result = await props.host.save(props.channelId, next, { mode: "keep" });
      if (mounted && !result.ok) error.set(result.message);
      return result.ok;
    } finally {
      if (mounted) saving.set(false);
    }
  };

  const changeConfig = (patch: Partial<unknown>) => {
    if (automatic()) return saveConfig(patch);
    configDraft.set({ ...asConfig(configDraft()), ...asConfig(patch) });
    error.set(null);
  };

  const changeCredential = (field: string, value: string) => {
    credentialDraft.set({ ...credentialDraft(), [field]: value });
    credentialAction.set("keep");
    error.set(null);
  };

  const clearCredential = () => {
    credentialDraft.set({});
    credentialAction.set("clear");
    error.set(null);
  };

  const cancelClearCredential = () => {
    if (credentialAction() !== "clear") return;
    credentialAction.set("keep");
    error.set(null);
  };

  return (
    <View
      // Runtime native entrance motion fades the channel detail without fading the opaque background.
      style={entrance.style}
      class="gap-4"
    >
      <Card
        testID={`${props.testIdPrefix}-detail-card`}
        class={props.compact ? "gap-4 p-4" : "gap-5 p-6"}
      >
        <View class="min-w-0 flex-row items-center gap-3">
          <ChannelAvatar definition={props.definition} />
          <View class="min-w-0 flex-1 flex-row flex-wrap items-center gap-2">
            <SectionHeading title={t(props.definition.labelKey)} />
            <If when={props.headerBadge !== undefined}>{() => props.headerBadge!()}</If>
          </View>
          <If when={props.headerAction !== undefined}>{() => props.headerAction!()}</If>
        </View>

        <If when={credentialState() === "missing"}>
          <InlineNotice
            testID={`${props.testIdPrefix}-key-missing`}
            tone="destructive"
            message={t(
              props.definition.credentialUnreadableKey ??
                "settings.capabilities.error.credentialUnreadable",
            )}
          />
        </If>

        <If when={props.definition.Settings !== undefined}>
          {() => {
            const Settings = props.definition.Settings!;
            // NSH snapshots spread props; pass each attribute so the controlled
            // binding and credential draft stay live while the user edits.
            return (
              <Settings
                binding={draftBinding()}
                savedBinding={savedBinding()}
                compact={props.compact}
                disabled={saving() || previewBusy()}
                savedCredential={savedCredential()}
                credentialState={credentialState()}
                credentialClearing={credentialAction() === "clear"}
                credentialDraft={credentialDraft()}
                host={settingsHost()}
                onChange={changeConfig}
                onCredentialChange={changeCredential}
                onClearCredential={clearCredential}
                onCancelClearCredential={cancelClearCredential}
              />
            );
          }}
        </If>

        <If when={error() !== null}>
          <InlineNotice
            testID={`${props.testIdPrefix}-error`}
            tone="destructive"
            message={error() ?? ""}
            onDismiss={() => error.set(null)}
          />
        </If>

        <If when={!automatic() || actionControl() !== null}>
          <View class="gap-3 border-t border-border pt-4">
            <View class="flex-row flex-wrap items-center justify-between gap-3">
              <If when={!automatic() && draftDirty()}>
                <View class="flex-row items-center gap-1.5">
                  <View class="size-1.5 shrink-0 rounded-full bg-warning" />
                  <Text class="text-xs text-muted-foreground">
                    {t("settings.capabilities.unsavedChanges")}
                  </Text>
                </View>
              </If>
              <View class="ml-auto flex-row flex-wrap items-center justify-end gap-2">
                <If when={!automatic() && draftDirty()}>
                  <Button
                    testID={`${props.testIdPrefix}-discard-changes`}
                    variant="ghost"
                    size="sm"
                    label={t("settings.capabilities.discardChanges")}
                    disabled={saving() || previewBusy()}
                    onPress={discardDraft}
                  />
                </If>
                <If when={actionControl()}>
                  {(control) => (
                    <Button
                      testID={control().testID}
                      variant="outline"
                      size="sm"
                      label={control().label()}
                      disabled={control().disabled()}
                      tooltip={control().tooltip?.()}
                      onPress={() => control().press()}
                    />
                  )}
                </If>
                <If when={!automatic()}>
                  <Button
                    testID={`${props.testIdPrefix}-save`}
                    variant="primary"
                    size="sm"
                    label={saving() ? t("common.saving") : t("common.save")}
                    disabled={saving() || previewBusy() || !saveAvailable()}
                    onPress={() => void save()}
                  />
                </If>
              </View>
            </View>
            <If when={props.footer !== undefined}>{() => props.footer!()}</If>
          </View>
        </If>
      </Card>
    </View>
  );
}

export function CapabilitySection(props: CapabilitySectionProps) {
  const credentialStates = signal<Record<string, CredentialState>>({});
  const addDialogOpen = signal(false);
  const adding = signal(false);
  const listBusy = signal(false);
  const focusRemoveAfterAdd = signal<string | null>(null);
  const listError = signal<string | null>(null);
  const removeDialogOpen = signal(false);
  const detailDialogOpen = signal(false);
  const rowRefs: Record<string, ViewRef> = {};
  const gripRefs: Record<string, ViewRef> = {};
  const fallbackFocusRefs: Record<string, ViewRef> = {};
  let pendingDialogCloseFocus: (() => void) | null = null;
  let returnChannel: string | null = null;
  let restoreFocusOnList = false;
  const skippedNoticeDismissedAt = signal<number | null | undefined>(undefined);
  let skippedNoticeDisposed = false;

  void Storage.getItem(skippedNoticeStorageKey(props.capability))
    .then((raw) => {
      if (!skippedNoticeDisposed) skippedNoticeDismissedAt.set(readDismissedSkippedCount(raw));
    })
    .catch(() => {
      if (!skippedNoticeDisposed) skippedNoticeDismissedAt.set(null);
    });
  cleanup(() => {
    skippedNoticeDisposed = true;
  });

  const selected = () => props.selected;
  const definitions = () =>
    new Map(props.registry.capabilities(props.capability).map((entry) => [entry.id, entry]));

  const focusAddButton = () => focusTarget(props.getAddButtonRef?.() ?? null);
  const skippedNoticeVisible = () =>
    props.collection.skippedCount() > 0 &&
    skippedNoticeDismissedAt() !== props.collection.skippedCount();
  const dismissSkippedNotice = async () => {
    const count = props.collection.skippedCount();
    if (count === 0 || skippedNoticeDismissedAt() === count) return;
    const previous = skippedNoticeDismissedAt();
    skippedNoticeDismissedAt.set(count);
    try {
      await Storage.setItem(skippedNoticeStorageKey(props.capability), String(count));
    } catch {
      if (skippedNoticeDisposed) return;
      skippedNoticeDismissedAt.set(previous);
      toast.error(t("settings.capabilities.dismissSkippedNoticeFailed"));
    }
  };

  effect(() => {
    const busy = adding() || listBusy();
    untracked(() => props.onAddBusyChange?.(busy));
  });
  cleanup(() => props.onAddBusyChange?.(false));

  effect(() => {
    const open = addDialogOpen() || removeDialogOpen() || detailDialogOpen();
    untracked(() => props.onDialogOpenChange?.(open));
  });
  cleanup(() => props.onDialogOpenChange?.(false));

  effect(() => {
    for (const id of props.collection.order()) {
      const ref = props.collection.binding(id)?.credentialRef ?? null;
      if (ref === null) {
        if (credentialStates()[id] !== "unknown") {
          untracked(() => credentialStates.set({ ...credentialStates(), [id]: "unknown" }));
        }
        continue;
      }
      void props.collection.readCredential(ref).then((record) => {
        if ((props.collection.binding(id)?.credentialRef ?? null) !== ref) return;
        const next: CredentialState = record === null ? "missing" : "readable";
        if (credentialStates()[id] === next) return;
        credentialStates.set({ ...credentialStates(), [id]: next });
      });
    }
  });

  effect(() => {
    const current = selected();
    if (current !== null) {
      returnChannel = current;
      restoreFocusOnList = true;
      return;
    }
    if (!restoreFocusOnList) return;
    restoreFocusOnList = false;
    const channel = returnChannel;
    queueMicrotask(() => {
      if (selected() === null && channel !== null) rowRefs[channel]?.focus();
    });
  });

  const handleOpenAddDialog = () => {
    if (
      adding() ||
      listBusy() ||
      props.collection.loadError() !== null ||
      props.collection.available().length === 0
    ) {
      return;
    }
    listError.set(null);
    pendingDialogCloseFocus = focusAddButton;
    addDialogOpen.set(true);
  };

  const unregisterAddTrigger = props.onRegisterAddTrigger?.(handleOpenAddDialog);
  if (unregisterAddTrigger) cleanup(unregisterAddTrigger);

  const addChannel = async (id: string): Promise<boolean> => {
    if (adding() || props.collection.loadError() !== null) return false;
    listError.set(null);
    adding.set(true);
    try {
      const result = await props.collection.add(id);
      if (!result.ok) {
        listError.set(result.message);
        return false;
      }
      return true;
    } finally {
      adding.set(false);
    }
  };

  const openAfterAdd = (id: string) => {
    if (hasDetailView(definitions().get(id))) {
      props.onSelect(id);
      return;
    }
    focusRemoveAfterAdd.set(id);
  };

  const handleSelectAddKind = async (id: string) => {
    if (adding()) return;
    const added = await addChannel(id);
    addDialogOpen.set(false);
    if (!added) return;
    pendingDialogCloseFocus = null;
    openAfterAdd(id);
  };

  const handleAddAvailableChannel = async (id: string) => {
    if (adding()) return;
    const added = await addChannel(id);
    if (!added) return;
    openAfterAdd(id);
  };

  const availableDefinitions = () => {
    if (props.collection.loadError() !== null) return [];
    const map = definitions();
    return props.collection
      .available()
      .map((id) => map.get(id))
      .filter((definition): definition is ErasedChannelDefinition => definition !== undefined);
  };

  /** Summaries may resolve a saved model to its display label through host services. */
  const describeChannel = (id: string): string => {
    const definition = definitions().get(id);
    const binding = props.collection.binding(id);
    if (definition === undefined || binding === null) return "";
    return definition.describe(binding, {
      resolveModelBinding: props.hostServices?.resolveModelBinding,
    });
  };

  const selectedDefinition = () => {
    const id = selected();
    if (id === null) return null;
    return definitions().get(id) ?? null;
  };

  /** A configurable channel or one with an explanation gets a detail pane once saved. */
  const selectedDetail = () => {
    const definition = selectedDefinition();
    const id = selected();
    if (definition === null || !hasDetailView(definition) || id === null) return null;
    return props.collection.binding(id) === null ? null : definition;
  };

  return (
    <>
      <If when={selectedDetail() === null}>
        <CapabilityList
          testIdPrefix={props.testIdPrefix}
          compact={props.compact}
          collection={props.collection}
          definitions={definitions()}
          describeChannel={describeChannel}
          credentialStates={credentialStates()}
          busy={adding()}
          listError={listError()}
          icon={EMPTY_ICONS[props.capability]}
          emptyTitleKey={props.labels.emptyKey}
          priorityHintKey={props.labels.priorityHintKey}
          showChannelRoles={props.labels.showChannelRoles !== false}
          extra={props.extra}
          notice={props.notice}
          showSkippedNotice={skippedNoticeVisible()}
          onDismissSkipped={() => void dismissSkippedNotice()}
          onClearError={() => listError.set(null)}
          onSetError={(message) => listError.set(message)}
          onBusyChange={(busy) => listBusy.set(busy)}
          onOpenChannel={(id) => props.onSelect(id)}
          onAddAvailableChannel={(id) => void handleAddAvailableChannel(id)}
          onFocusAddButton={focusAddButton}
          focusRemoveId={() => focusRemoveAfterAdd()}
          onFocusRemoveConsumed={() => focusRemoveAfterAdd.set(null)}
          onRowRef={(id, node) => {
            if (node) rowRefs[id] = node;
            else delete rowRefs[id];
          }}
          onGripRef={(id, node) => {
            if (node) gripRefs[id] = node;
            else delete gripRefs[id];
          }}
          onRowFocusRef={(id, node) => {
            if (node) fallbackFocusRefs[id] = node;
            else delete fallbackFocusRefs[id];
          }}
          onFocusGrip={(id) => gripRefs[id]?.focus()}
          onFocusChannelFallback={(id) =>
            focusTarget(rowRefs[id] ?? fallbackFocusRefs[id] ?? props.getAddButtonRef?.() ?? null)
          }
          onRemoveDialogOpenChange={(open) => removeDialogOpen.set(open)}
        />
      </If>

      <CapabilitySectionAddDialog
        testIdPrefix={props.testIdPrefix}
        open={addDialogOpen()}
        available={availableDefinitions()}
        busy={adding()}
        onOpenChange={(open) => addDialogOpen.set(open)}
        onSelect={(id) => void handleSelectAddKind(id)}
        onClose={() => {
          const run = pendingDialogCloseFocus;
          pendingDialogCloseFocus = null;
          run?.();
        }}
      />

      <If when={selectedDetail()}>
        {(definition) =>
          selected() !== null && props.collection.binding(selected()!) !== null ? (
            <If
              when={definition().configurable}
              else={
                <CapabilityInfoDetail
                  definition={definition()}
                  testIdPrefix={props.testIdPrefix}
                  compact={props.compact}
                />
              }
            >
              <CapabilityDetail
                channelId={selected()!}
                definition={definition()}
                host={props.collection}
                testIdPrefix={props.testIdPrefix}
                compact={props.compact}
                hostServices={props.hostServices ?? {}}
                onDialogOpenChange={(open) => detailDialogOpen.set(open)}
              />
            </If>
          ) : null
        }
      </If>
    </>
  );
}
