import { t } from "nsh/i18n";
import { Text } from "nsh";
import cubeIcon from "../../../../assets/icons/cube-outline.svg";
import type {
  CapabilityChannelDefinition,
  ChannelBinding,
  ChannelBindingStore,
} from "../../../../src/framework/integrations";
import type {
  WordbookEntryInput,
  WordbookResult,
} from "../../../../src/integrations/wordbook/types";

export interface TestDestinationConfig {
  mark: string;
}

const binding: ChannelBinding<TestDestinationConfig> = {
  enabled: true,
  configured: true,
  config: { mark: "test" },
  credentialRef: null,
};

const store: ChannelBindingStore<TestDestinationConfig> = {
  load: async () => binding,
  save: async () => ({ ok: true }),
  setEnabled: async () => ({ ok: true }),
  readCredential: async () => null,
  loadError: () => null,
};

function TestSettings() {
  return <Text testID="settings-wordbook-test-editor">Test destination</Text>;
}

/** A second wordbook destination for host tests: it renders its own editor, not Anki's. */
export function createTestWordbookDestination(): CapabilityChannelDefinition<
  TestDestinationConfig,
  WordbookEntryInput,
  WordbookResult
> {
  return {
    id: "test-destination",
    capability: "wordbook",
    labelKey: "settings.sections.wordbook",
    icon: cubeIcon,
    configurable: true,
    portability: { kind: "local-only" },
    config: {
      parse: (raw) =>
        typeof raw === "object" &&
        raw !== null &&
        typeof (raw as { mark?: unknown }).mark === "string"
          ? (raw as TestDestinationConfig)
          : null,
      defaults: () => ({ mark: "test" }),
    },
    isConfigured: () => true,
    credential: null,
    describe: () => t("settings.sections.wordbook"),
    readiness: async () => ({ ready: true }),
    execute: async () => ({ ok: true }),
    failureKey: () => null,
    bindingStore: store,
    Settings: TestSettings,
  };
}
