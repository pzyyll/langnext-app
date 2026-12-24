import { batch, signal, type ViewRef } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import type { CapabilityId, ChannelCollection } from "../../framework/integrations";
import { dictionaryChannels } from "../dictionary/store";
import { detectChannels } from "../language-detection/store";
import { modelsStore } from "../models/store";
import { ocrChannels } from "../ocr/store";
import { presetsStore } from "../presets/store";
import { ttsChannels } from "../tts/store";

export type CapabilitySectionId = "language-detection" | "dictionary" | "ocr" | "tts";

export type IntegrationSectionId = "models" | "presets" | CapabilitySectionId | "wordbook";

export interface IntegrationsTitleBarAction {
  testID: string;
  label: string;
  disabled: boolean;
  onRef: (node: ViewRef | null) => void;
  onPress: () => void;
}

export interface IntegrationsTitleBarInfo {
  testID: string;
  hint: string;
  disabled: boolean;
}

export interface IntegrationsTitleBarView {
  info: IntegrationsTitleBarInfo | null;
  action: IntegrationsTitleBarAction | null;
}

export interface TitleBarActionRegistration {
  onAdd: () => void;
  onAddRef: (node: ViewRef | null) => void;
}

interface CapabilityMeta {
  capability: CapabilityId;
  testIdPrefix: string;
  addKey: TranslationKey;
  priorityHintKey: TranslationKey;
}

const CAPABILITY_META: Record<CapabilitySectionId, CapabilityMeta> = {
  "language-detection": {
    capability: "detect",
    testIdPrefix: "settings-detection",
    addKey: "settings.languageDetection.addChannel",
    priorityHintKey: "settings.languageDetection.priorityHint",
  },
  dictionary: {
    capability: "dictionary",
    testIdPrefix: "settings-dictionary",
    addKey: "settings.dictionary.addChannel",
    priorityHintKey: "settings.dictionary.priorityHint",
  },
  ocr: {
    capability: "ocr",
    testIdPrefix: "settings-ocr",
    addKey: "settings.ocr.addChannel",
    priorityHintKey: "settings.ocr.priorityHint",
  },
  tts: {
    capability: "tts",
    testIdPrefix: "settings-tts",
    addKey: "settings.tts.addChannel",
    priorityHintKey: "settings.tts.priorityHint",
  },
};

function collectionFor(capability: CapabilityId): ChannelCollection {
  if (capability === "tts") return ttsChannels;
  if (capability === "ocr") return ocrChannels;
  if (capability === "dictionary") return dictionaryChannels;
  return detectChannels;
}

function isCapabilitySectionId(section: IntegrationSectionId): section is CapabilitySectionId {
  return (
    section === "language-detection" ||
    section === "dictionary" ||
    section === "ocr" ||
    section === "tts"
  );
}

/** Per-window controller coordinating Integrations list header controls inside the title bar. */
export function createIntegrationsTitleBar() {
  const modelsDetailOpen = signal(false);
  const presetsDetailOpen = signal(false);
  const selectedCapabilityChannel = signal<string | null>(null);
  const sectionDialogOpen = signal(false);
  const detectionBusy = signal(false);
  const dictionaryBusy = signal(false);
  const ocrBusy = signal(false);
  const ttsBusy = signal(false);

  let modelsActions: TitleBarActionRegistration | null = null;
  let presetsActions: TitleBarActionRegistration | null = null;
  const capabilityActions: Partial<Record<CapabilitySectionId, TitleBarActionRegistration>> = {};

  const registerModelsActions = (registration: TitleBarActionRegistration): (() => void) => {
    modelsActions = registration;
    return () => {
      if (modelsActions === registration) {
        modelsActions = null;
      }
    };
  };

  const registerPresetsActions = (registration: TitleBarActionRegistration): (() => void) => {
    presetsActions = registration;
    return () => {
      if (presetsActions === registration) {
        presetsActions = null;
      }
    };
  };

  const registerCapabilityActions = (
    section: CapabilitySectionId,
    registration: TitleBarActionRegistration,
  ): (() => void) => {
    capabilityActions[section] = registration;
    return () => {
      if (capabilityActions[section] === registration) {
        delete capabilityActions[section];
      }
    };
  };

  const resetSubDetail = () => {
    batch(() => {
      modelsDetailOpen.set(false);
      presetsDetailOpen.set(false);
      selectedCapabilityChannel.set(null);
      sectionDialogOpen.set(false);
    });
  };

  const busySignal = (section: CapabilitySectionId) => {
    switch (section) {
      case "language-detection":
        return detectionBusy;
      case "dictionary":
        return dictionaryBusy;
      case "ocr":
        return ocrBusy;
      case "tts":
        return ttsBusy;
    }
  };

  const setCapabilityAddBusy = (section: CapabilitySectionId, busy: boolean) => {
    busySignal(section).set(busy);
  };

  const view = (section: IntegrationSectionId): IntegrationsTitleBarView => {
    if (section === "models") {
      if (modelsDetailOpen()) {
        return { info: null, action: null };
      }
      const channels = modelsStore.channels();
      const showAdd =
        !modelsStore.channelsLoading() && !modelsStore.channelsError() && channels.length > 0;
      const action: IntegrationsTitleBarAction | null = showAdd
        ? {
            testID: "add-channel-button",
            label: t("models.channel.add"),
            disabled: false,
            onRef: (node) => modelsActions?.onAddRef(node),
            onPress: () => modelsActions?.onAdd(),
          }
        : null;
      return { info: null, action };
    }

    if (section === "presets") {
      if (presetsDetailOpen()) {
        return { info: null, action: null };
      }
      const records = presetsStore.records();
      const isReady = presetsStore.status().kind === "ready";
      const action: IntegrationsTitleBarAction | null =
        isReady && records.length > 0
          ? {
              testID: "add-preset-button",
              label: t("presets.action.add"),
              disabled: presetsStore.mutating(),
              onRef: (node) => presetsActions?.onAddRef(node),
              onPress: () => presetsActions?.onAdd(),
            }
          : null;
      return { info: null, action };
    }

    if (isCapabilitySectionId(section)) {
      if (selectedCapabilityChannel() !== null) {
        return { info: null, action: null };
      }
      const meta = CAPABILITY_META[section];
      const info: IntegrationsTitleBarInfo = {
        testID: `${meta.testIdPrefix}-priority-info`,
        hint: t(meta.priorityHintKey),
        disabled: sectionDialogOpen(),
      };
      const collection = collectionFor(meta.capability);
      const showAdd = collection.loadError() === null && collection.available().length > 0;
      const action: IntegrationsTitleBarAction | null = showAdd
        ? {
            testID: `${meta.testIdPrefix}-add`,
            label: t(meta.addKey),
            disabled: busySignal(section)(),
            onRef: (node) => {
              capabilityActions[section]?.onAddRef(node);
            },
            onPress: () => {
              capabilityActions[section]?.onAdd();
            },
          }
        : null;
      return { info, action };
    }

    return { info: null, action: null };
  };

  return {
    selectedCapabilityChannel,
    sectionDialogOpen,
    setModelsDetailOpen: (open: boolean) => modelsDetailOpen.set(open),
    setPresetsDetailOpen: (open: boolean) => presetsDetailOpen.set(open),
    setCapabilityAddBusy,
    registerModelsActions,
    registerPresetsActions,
    registerCapabilityActions,
    resetSubDetail,
    view,
  };
}

export type IntegrationsTitleBar = ReturnType<typeof createIntegrationsTitleBar>;
