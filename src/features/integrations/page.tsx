import {
  cleanup,
  effect,
  platform,
  Scroll,
  signal,
  untracked,
  Text,
  View,
  type ViewRef,
} from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import type { NavigationLeaveGuard } from "../../components/layout/navigation-leave-guard";
import {
  contentBodyClass,
  contentHeaderClass,
  isCompactPageLayout,
} from "../../components/layout/page-surface";
import { SplitPane } from "../../components/layout/split-pane";
import { Badge } from "../../components/ui/badge";
import { Breadcrumb, type BreadcrumbItem } from "../../components/ui/breadcrumb";
import { Button } from "../../components/ui/button";
import { ConfirmDialog } from "../../components/ui/dialog";
import { Icon, type IconName } from "../../components/ui/icon";
import { InlineNotice } from "../../components/ui/inline-notice";
import { getIntegrationRegistry, type CapabilityId } from "../../framework/integrations";
import { canCaptureScreen } from "../../platform/screen-capture";
import { dictionaryChannels } from "../dictionary/store";
import { detectChannels } from "../language-detection/store";
import { ModelsSection } from "../models/page";
import { modelsStore } from "../models/store";
import { ocrChannels } from "../ocr/store";
import { PresetsSection } from "../presets/page";
import { presetsStore } from "../presets/store";
import { modelHostServices, ttsAudioHost } from "../settings/capability-host-services";
import { CapabilitySection } from "../settings/capability-section";
import { DetectionPreferencesCard } from "../settings/detection-preferences-card";
import { WordbookSection } from "../settings/wordbook-section";
import { ttsChannels } from "../tts/store";
import { createIntegrationsTitleBar, type IntegrationsTitleBar } from "./title-bar";

export type IntegrationSection =
  | "models"
  | "presets"
  | "language-detection"
  | "dictionary"
  | "ocr"
  | "tts"
  | "wordbook";

interface IntegrationSectionEntry {
  id: IntegrationSection;
  labelKey: TranslationKey;
  icon: IconName;
}

interface IntegrationGroup {
  id: string;
  labelKey: TranslationKey;
  sections: readonly IntegrationSectionEntry[];
}

const INTEGRATION_GROUPS: readonly IntegrationGroup[] = [
  {
    id: "translation",
    labelKey: "integrations.groups.translation",
    sections: [
      { id: "models", labelKey: "integrations.sections.models", icon: "mdi:cube-outline" },
      { id: "presets", labelKey: "integrations.sections.presets", icon: "mdi:list-box-outline" },
    ],
  },
  {
    id: "capabilities",
    labelKey: "integrations.groups.capabilities",
    sections: [
      {
        id: "language-detection",
        labelKey: "settings.sections.languageDetection",
        icon: "mdi:translate",
      },
      { id: "ocr", labelKey: "settings.sections.ocr", icon: "mdi:ocr" },
      { id: "tts", labelKey: "settings.sections.tts", icon: "mdi:tts" },
      {
        id: "dictionary",
        labelKey: "settings.sections.dictionary",
        icon: "mdi:book-open-variant-outline",
      },
    ],
  },
];

const WORD_BOOK_SECTION: IntegrationSectionEntry = {
  id: "wordbook",
  labelKey: "settings.sections.wordbook",
  icon: "mdi:bookmark-outline",
};

function integrationGroups(wordbook: boolean): readonly IntegrationGroup[] {
  if (!wordbook) return INTEGRATION_GROUPS;
  return INTEGRATION_GROUPS.map((group) =>
    group.id === "capabilities"
      ? { ...group, sections: [...group.sections, WORD_BOOK_SECTION] }
      : group,
  );
}

const WORD_BOOK_DRAFT = {
  titleKey: "settings.wordbook.discardTitle",
  descriptionKey: "settings.wordbook.discardDescription",
  confirmKey: "settings.wordbook.discardConfirm",
} as const;

function sectionLabelKey(
  groups: readonly IntegrationGroup[],
  section: IntegrationSection,
): TranslationKey {
  for (const group of groups) {
    const entry = group.sections.find((item) => item.id === section);
    if (entry) return entry.labelKey;
  }
  return "integrations.sections.models";
}

const selectedSection = signal<IntegrationSection>("models");

/** Active Integrations section for window title-bar controls. */
export function activeIntegrationSection(): IntegrationSection {
  return selectedSection();
}

/** Reactive label key for the active Integrations section, shown in the window title bar. */
export function activeIntegrationSectionLabelKey(): TranslationKey {
  const section = selectedSection();
  if (section === "wordbook") return WORD_BOOK_SECTION.labelKey;
  return sectionLabelKey(INTEGRATION_GROUPS, section);
}
const resetSubDetailNonce = signal(0);

/** Opens Integrations at `section` and resets any nested sub-detail view. */
export function selectIntegrationSection(section: IntegrationSection): void {
  selectedSection.set(section);
  resetSubDetailNonce.update((value) => value + 1);
}

type CapabilitySectionId = "language-detection" | "dictionary" | "ocr" | "tts";

interface CapabilitySectionMeta {
  capability: CapabilityId;
  testIdPrefix: string;
  titleKey: TranslationKey;
  addKey: TranslationKey;
  emptyKey: TranslationKey;
  priorityHintKey: TranslationKey;
  breadcrumbLabelKey: TranslationKey;
}

const CAPABILITY_SECTIONS: Record<CapabilitySectionId, CapabilitySectionMeta> = {
  "language-detection": {
    capability: "detect",
    testIdPrefix: "settings-detection",
    titleKey: "settings.sections.languageDetection",
    addKey: "settings.languageDetection.addChannel",
    emptyKey: "settings.languageDetection.emptyTitle",
    priorityHintKey: "settings.languageDetection.priorityHint",
    breadcrumbLabelKey: "settings.languageDetection.breadcrumbLabel",
  },
  dictionary: {
    capability: "dictionary",
    testIdPrefix: "settings-dictionary",
    titleKey: "settings.sections.dictionary",
    addKey: "settings.dictionary.addChannel",
    emptyKey: "settings.dictionary.emptyTitle",
    priorityHintKey: "settings.dictionary.priorityHint",
    breadcrumbLabelKey: "settings.dictionary.breadcrumbLabel",
  },
  ocr: {
    capability: "ocr",
    testIdPrefix: "settings-ocr",
    titleKey: "settings.sections.ocr",
    addKey: "settings.ocr.addChannel",
    emptyKey: "settings.ocr.emptyTitle",
    priorityHintKey: "settings.ocr.priorityHint",
    breadcrumbLabelKey: "settings.ocr.breadcrumbLabel",
  },
  tts: {
    capability: "tts",
    testIdPrefix: "settings-tts",
    titleKey: "settings.sections.tts",
    addKey: "settings.tts.addChannel",
    emptyKey: "settings.tts.emptyTitle",
    priorityHintKey: "settings.tts.priorityHint",
    breadcrumbLabelKey: "settings.tts.breadcrumbLabel",
  },
};

function isCapabilitySection(section: IntegrationSection): section is CapabilitySectionId {
  return (
    section === "language-detection" ||
    section === "dictionary" ||
    section === "ocr" ||
    section === "tts"
  );
}

function capabilityLabels(section: CapabilitySectionId) {
  const meta = CAPABILITY_SECTIONS[section];
  return {
    titleKey: meta.titleKey,
    addKey: meta.addKey,
    emptyKey: meta.emptyKey,
    priorityHintKey: meta.priorityHintKey,
    // Dictionary order is the tab order, not a primary and its backups.
    showChannelRoles: section !== "dictionary",
  };
}

interface HeaderBreadcrumb {
  testID: string;
  accessibilityLabel: string;
  items: readonly BreadcrumbItem[];
}

export function IntegrationsPage(props: {
  platformOs?: string;
  titleBar?: IntegrationsTitleBar;
  onRegisterLeaveGuard?: (guard: NavigationLeaveGuard) => () => void;
}) {
  const compact = isCompactPageLayout;
  const currentOs = () => props.platformOs ?? platform.os;
  const wordbook = getIntegrationRegistry().capabilities("wordbook").length > 0;
  const groups = integrationGroups(wordbook);
  const titleBar = props.titleBar ?? createIntegrationsTitleBar();

  const selectedChannel = titleBar.selectedCapabilityChannel;
  const sectionDialogOpen = titleBar.sectionDialogOpen;
  const sectionDirty = signal(false);
  const leavePrompt = signal<{
    id: string;
    keys: typeof WORD_BOOK_DRAFT;
    proceed: (() => void) | null;
  } | null>(null);

  let activeSectionLeaveGuard: NavigationLeaveGuard | null = null;
  let activeSectionReset: (() => void) | null = null;

  const registerSectionLeaveGuard = (guard: NavigationLeaveGuard) => {
    activeSectionLeaveGuard = guard;
    return () => {
      if (activeSectionLeaveGuard === guard) {
        activeSectionLeaveGuard = null;
      }
    };
  };

  const registerSectionReset = (reset: () => void) => {
    activeSectionReset = reset;
    return () => {
      if (activeSectionReset === reset) {
        activeSectionReset = null;
      }
    };
  };

  let lastResetNonce = resetSubDetailNonce();
  effect(() => {
    const nonce = resetSubDetailNonce();
    if (nonce === lastResetNonce) return;
    lastResetNonce = nonce;
    untracked(() => {
      titleBar.resetSubDetail();
      activeSectionReset?.();
    });
  });

  const setSectionDirty = (dirty: boolean) => sectionDirty.set(dirty);

  const requestLeave = (proceed: () => void): boolean => {
    if (activeSectionLeaveGuard && !activeSectionLeaveGuard(proceed)) {
      return false;
    }
    if (!wordbook || selectedSection() !== "wordbook" || !sectionDirty()) return true;
    leavePrompt.set({ id: "wordbook", keys: WORD_BOOK_DRAFT, proceed });
    return false;
  };

  const closeLeavePrompt = () => {
    const prompt = leavePrompt();
    if (prompt === null) return;
    leavePrompt.set({ id: prompt.id, keys: prompt.keys, proceed: null });
  };

  const confirmLeave = () => {
    const prompt = leavePrompt();
    if (prompt === null || prompt.proceed === null) return;
    leavePrompt.set({ id: prompt.id, keys: prompt.keys, proceed: null });
    sectionDirty.set(false);
    prompt.proceed();
  };

  if (props.onRegisterLeaveGuard) {
    const unregister = props.onRegisterLeaveGuard((proceed) => requestLeave(proceed));
    cleanup(unregister);
  }

  const switchSection = (nextSection: IntegrationSection) => {
    if (nextSection === selectedSection()) {
      titleBar.resetSubDetail();
      activeSectionReset?.();
      return;
    }
    const apply = () => {
      selectedSection.set(nextSection);
      titleBar.resetSubDetail();
    };
    if (!requestLeave(apply)) return;
    apply();
  };

  let detectionAddButtonNode: ViewRef | null = null;
  let dictionaryAddButtonNode: ViewRef | null = null;
  let ocrAddButtonNode: ViewRef | null = null;
  let ttsAddButtonNode: ViewRef | null = null;
  let openDetectionAddDialog: (() => void) | null = null;
  let openDictionaryAddDialog: (() => void) | null = null;
  let openOcrAddDialog: (() => void) | null = null;
  let openTtsAddDialog: (() => void) | null = null;

  cleanup(
    titleBar.registerCapabilityActions("language-detection", {
      onAdd: () => openDetectionAddDialog?.(),
      onAddRef: (node) => {
        detectionAddButtonNode = node;
      },
    }),
  );
  cleanup(
    titleBar.registerCapabilityActions("dictionary", {
      onAdd: () => openDictionaryAddDialog?.(),
      onAddRef: (node) => {
        dictionaryAddButtonNode = node;
      },
    }),
  );
  cleanup(
    titleBar.registerCapabilityActions("ocr", {
      onAdd: () => openOcrAddDialog?.(),
      onAddRef: (node) => {
        ocrAddButtonNode = node;
      },
    }),
  );
  cleanup(
    titleBar.registerCapabilityActions("tts", {
      onAdd: () => openTtsAddDialog?.(),
      onAddRef: (node) => {
        ttsAddButtonNode = node;
      },
    }),
  );

  const activeCapabilitySection = (): CapabilitySectionMeta | null => {
    const section = selectedSection();
    return isCapabilitySection(section) ? CAPABILITY_SECTIONS[section] : null;
  };

  const selectedDefinition = () => {
    const meta = activeCapabilitySection();
    const id = selectedChannel();
    if (meta === null || id === null) return null;
    return (
      getIntegrationRegistry()
        .capabilities(meta.capability)
        .find((definition) => definition.id === id) ?? null
    );
  };

  const headerBreadcrumb = (): HeaderBreadcrumb | null => {
    const meta = activeCapabilitySection();
    const definition = selectedDefinition();
    if (meta === null || definition === null) return null;
    return {
      testID: `${meta.testIdPrefix}-breadcrumb`,
      accessibilityLabel: t(meta.breadcrumbLabelKey),
      items: [
        {
          label: t(meta.titleKey),
          testID: `${meta.testIdPrefix}-breadcrumb-root`,
          onPress: () => selectedChannel.set(null),
        },
        {
          label: t(definition.labelKey),
          testID: `${meta.testIdPrefix}-detail-title`,
        },
      ],
    };
  };

  const showingBreadcrumb = () => headerBreadcrumb() !== null;
  const headerPaddingClass = () => (compact() ? "pl-2 pr-4" : "pl-4 pr-6");

  const navCount = (section: IntegrationSection): number | null => {
    if (section === "models") {
      const count = modelsStore.channels().length;
      return count > 0 ? count : null;
    }
    if (section === "presets") {
      const count = presetsStore.records().length;
      return count > 0 ? count : null;
    }
    return null;
  };

  const isOwnedSection = () => selectedSection() === "models" || selectedSection() === "presets";

  return (
    <>
      <SplitPane
        page="integrations"
        handleAccessibilityLabel={t("integrations.resizeLabel")}
        rail={
          <View testID="integrations-rail" class="min-w-0 flex-1 bg-surface-rail">
            <Scroll class="min-h-0 flex-1">
              <View
                role="navigation"
                accessibilityLabel={t("integrations.navLabel")}
                class="gap-5 px-2.5 py-3"
              >
                <Each of={groups} key={(group) => group.id}>
                  {(group) => (
                    <View class="gap-1.5">
                      <Text
                        testID={`integrations-group-${group().id}`}
                        role="header"
                        class="min-w-0 truncate px-2 text-xs font-medium text-muted-foreground"
                      >
                        {t(group().labelKey)}
                      </Text>
                      <View class="gap-0.5">
                        <Each of={group().sections} key={(item) => item.id}>
                          {(item) => {
                            const isSelected = () => selectedSection() === item().id;
                            return (
                              <Button
                                testID={`integrations-nav-${item().id}`}
                                variant="nav"
                                size="nav"
                                selected={isSelected()}
                                accessibilityLabel={t(item().labelKey)}
                                onPress={() => switchSection(item().id)}
                                class="w-full"
                              >
                                <Icon
                                  name={item().icon}
                                  tone={isSelected() ? "foreground" : "muted-foreground"}
                                  class="size-4 shrink-0"
                                />
                                <Text class="min-w-0 flex-1 truncate text-sm font-normal text-foreground/80 group-hover:text-foreground group-selected:font-semibold group-selected:text-foreground">
                                  {t(item().labelKey)}
                                </Text>
                                <If when={navCount(item().id) !== null}>
                                  <Badge
                                    testID={`integrations-nav-count-${item().id}`}
                                    label={String(navCount(item().id))}
                                    tone="neutral"
                                    pill
                                  />
                                </If>
                              </Button>
                            );
                          }}
                        </Each>
                      </View>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          </View>
        }
        detail={
          <View testID="integrations-detail" class="min-w-0 flex-1 bg-background">
            <If when={selectedSection() === "models"}>
              <View testID="models-section" class="min-h-0 min-w-0 flex-1">
                <ModelsSection
                  titleBar={titleBar}
                  onRegisterLeaveGuard={registerSectionLeaveGuard}
                  onRegisterResetToList={registerSectionReset}
                />
              </View>
            </If>

            <If when={selectedSection() === "presets"}>
              <View testID="presets-section" class="min-h-0 min-w-0 flex-1">
                <PresetsSection
                  titleBar={titleBar}
                  onRegisterLeaveGuard={registerSectionLeaveGuard}
                  onRegisterResetToList={registerSectionReset}
                  onNavigateToModels={() => switchSection("models")}
                />
              </View>
            </If>

            <If when={!isOwnedSection()}>
              <If when={showingBreadcrumb()}>
                <View class="shrink-0">
                  <View class={contentHeaderClass(compact(), headerPaddingClass())}>
                    <Breadcrumb
                      testID={headerBreadcrumb()!.testID}
                      accessibilityLabel={headerBreadcrumb()!.accessibilityLabel}
                      items={headerBreadcrumb()!.items}
                    />
                  </View>
                </View>
              </If>
              <Scroll class="min-h-0 flex-1">
                <View
                  class={contentBodyClass(
                    compact(),
                    "gap-5",
                    "max-w-4xl",
                    showingBreadcrumb() ? "under-header" : "standalone",
                  )}
                >
                  <If when={selectedSection() === "language-detection"}>
                    <CapabilitySection
                      capability="detect"
                      testIdPrefix="settings-detection"
                      registry={getIntegrationRegistry()}
                      collection={detectChannels}
                      labels={capabilityLabels("language-detection")}
                      compact={compact()}
                      selected={selectedChannel()}
                      onSelect={(id) => selectedChannel.set(id)}
                      extra={() => <DetectionPreferencesCard compact={compact()} />}
                      hostServices={modelHostServices("text", () => switchSection("models"))}
                      getAddButtonRef={() => detectionAddButtonNode}
                      onRegisterAddTrigger={(open) => {
                        openDetectionAddDialog = open;
                        return () => {
                          if (openDetectionAddDialog === open) openDetectionAddDialog = null;
                        };
                      }}
                      onAddBusyChange={(busy) =>
                        titleBar.setCapabilityAddBusy("language-detection", busy)
                      }
                      onDialogOpenChange={(open) => sectionDialogOpen.set(open)}
                    />
                  </If>
                  <If when={selectedSection() === "dictionary"}>
                    <CapabilitySection
                      capability="dictionary"
                      testIdPrefix="settings-dictionary"
                      registry={getIntegrationRegistry()}
                      collection={dictionaryChannels}
                      labels={capabilityLabels("dictionary")}
                      compact={compact()}
                      selected={selectedChannel()}
                      onSelect={(id) => selectedChannel.set(id)}
                      hostServices={modelHostServices("text", () => switchSection("models"))}
                      getAddButtonRef={() => dictionaryAddButtonNode}
                      onRegisterAddTrigger={(open) => {
                        openDictionaryAddDialog = open;
                        return () => {
                          if (openDictionaryAddDialog === open) openDictionaryAddDialog = null;
                        };
                      }}
                      onAddBusyChange={(busy) => titleBar.setCapabilityAddBusy("dictionary", busy)}
                      onDialogOpenChange={(open) => sectionDialogOpen.set(open)}
                    />
                  </If>
                  <If when={selectedSection() === "ocr"}>
                    <CapabilitySection
                      capability="ocr"
                      testIdPrefix="settings-ocr"
                      registry={getIntegrationRegistry()}
                      collection={ocrChannels}
                      labels={capabilityLabels("ocr")}
                      compact={compact()}
                      selected={selectedChannel()}
                      onSelect={(id) => selectedChannel.set(id)}
                      notice={() =>
                        !canCaptureScreen(currentOs()) ? (
                          <InlineNotice
                            testID="settings-ocr-capture-unavailable"
                            tone="warning"
                            message={t("settings.ocr.captureUnavailable")}
                          />
                        ) : null
                      }
                      hostServices={modelHostServices("image", () => switchSection("models"))}
                      getAddButtonRef={() => ocrAddButtonNode}
                      onRegisterAddTrigger={(open) => {
                        openOcrAddDialog = open;
                        return () => {
                          if (openOcrAddDialog === open) openOcrAddDialog = null;
                        };
                      }}
                      onAddBusyChange={(busy) => titleBar.setCapabilityAddBusy("ocr", busy)}
                      onDialogOpenChange={(open) => sectionDialogOpen.set(open)}
                    />
                  </If>
                  <If when={selectedSection() === "tts"}>
                    <CapabilitySection
                      capability="tts"
                      testIdPrefix="settings-tts"
                      registry={getIntegrationRegistry()}
                      collection={ttsChannels}
                      labels={capabilityLabels("tts")}
                      compact={compact()}
                      selected={selectedChannel()}
                      onSelect={(id) => selectedChannel.set(id)}
                      hostServices={{ audio: ttsAudioHost }}
                      getAddButtonRef={() => ttsAddButtonNode}
                      onRegisterAddTrigger={(open) => {
                        openTtsAddDialog = open;
                        return () => {
                          if (openTtsAddDialog === open) openTtsAddDialog = null;
                        };
                      }}
                      onAddBusyChange={(busy) => titleBar.setCapabilityAddBusy("tts", busy)}
                      onDialogOpenChange={(open) => sectionDialogOpen.set(open)}
                    />
                  </If>
                  <If when={selectedSection() === "wordbook"}>
                    <WordbookSection compact={compact()} onDirtyChange={setSectionDirty} />
                  </If>
                </View>
              </Scroll>
            </If>
          </View>
        }
      />
      <ConfirmDialog
        testID={leavePrompt() ? `settings-${leavePrompt()!.id}-discard` : undefined}
        open={leavePrompt()?.proceed != null}
        title={leavePrompt() ? t(leavePrompt()!.keys.titleKey) : ""}
        description={leavePrompt() ? t(leavePrompt()!.keys.descriptionKey) : ""}
        confirmLabel={leavePrompt() ? t(leavePrompt()!.keys.confirmKey) : undefined}
        onOpenChange={(open) => {
          if (!open) closeLeavePrompt();
        }}
        onConfirm={confirmLeave}
      />
    </>
  );
}
