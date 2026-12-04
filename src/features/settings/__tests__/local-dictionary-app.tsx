// ABOUTME: Test app for the local dictionary channel in the shared capability settings host.
// ABOUTME: It registers a stub native runtime so the flow runs headless.
import { mount, signal, Storage, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Button } from "../../../components/ui/button";
import { createChannelCollection } from "../../../framework/integrations/channel-collection";
import { createCredentialVault } from "../../../framework/integrations/credential-vault";
import { createIntegrationRegistry } from "../../../framework/integrations/registry";
import { createLocalDictionaryChannel } from "../../../integrations/dictionary/channels/local";
import type { LocalDictionaryRuntime } from "../../../platform/dictionary-native";
import { CapabilitySection } from "../capability-section";
import { loadLanguage } from "../language";

/** The collection key the local dictionary settings tests seed and read. */
export const LOCAL_DICTIONARY_TEST_STORAGE_KEY = "integrations.dictionary.local-test.v1";

/** 1×1 PNG returned for an MDX path when the cover test flag is set. */
const COVER_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

let indexStatusReads = 0;
let scanCount = 0;

const stubRuntime: LocalDictionaryRuntime = {
  classifyLocalPaths: async (paths) =>
    paths.map((path) => {
      const lower = path.trim().toLowerCase();
      if (!lower) return "unsupported";
      if (lower.endsWith(".mdx")) return "file";
      if (lower.endsWith(".txt") || lower.endsWith(".mdd") || lower.endsWith(".pdf")) {
        return "unsupported";
      }
      if (lower.includes("missing")) return "missing";
      return "folder";
    }),
  scanLocal: async (directory, recursive) => {
    const scanDelay = Number((await Storage.getItem("__test.scanDelay")) ?? "0");
    if (scanDelay > 0) await new Promise((resolve) => setTimeout(resolve, scanDelay));
    if (directory.includes("missing")) throw new Error("open_failed");
    if (directory.includes("bad")) {
      return { sources: [], errors: [{ path: directory, code: "corrupt" }] };
    }
    if (directory.includes("toomany")) {
      return { sources: [], errors: [{ path: directory, code: "too_many_entries" }] };
    }
    if (directory.includes("slow")) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return {
        sources: [
          {
            path: directory,
            title: "Slow dictionary",
            entries: 2,
            bytes: 100,
            hasResources: false,
            hasScript: false,
          },
        ],
        errors: [],
      };
    }
    const changed = ++scanCount > 1 && (await Storage.getItem("__test.changeOnRescan")) === "yes";
    const sources = [
      {
        path: directory,
        title: changed
          ? "Updated dictionary"
          : directory === "/picked/one.mdx"
            ? "Bilingual dictionary"
            : "Demo dictionary",
        entries: directory === "/picked/one.mdx" ? 2 : 7,
        bytes: 2048,
        hasResources: directory !== "/picked/one.mdx",
        hasScript: directory.includes("scripted"),
      },
    ];
    if (recursive && directory === "/dicts") {
      sources.push({
        path: "/dicts/subfolder/nested.mdx",
        title: "Nested dictionary",
        entries: 54,
        bytes: 4096,
        hasResources: false,
        hasScript: (await Storage.getItem("__test.nestedScripts")) === "yes",
      });
    }
    return { sources, errors: [] };
  },
  sourcesAvailable: async (files, directories) => files.length + directories.length > 0,
  lookupLocal: async () => ({ hit: null, failure: null }),
  lookupInDictionary: async () => ({ hit: null, failure: null }),
  renderEntry: async () => ({
    html: "<p>entry</p>",
    oversize: false,
    skippedAssets: 0,
    assetsDropped: false,
  }),
  readPronunciation: async () => new Uint8Array(),
  readCover: async (path) => {
    if ((await Storage.getItem("__test.cover")) !== "yes") return new Uint8Array();
    if (!path.toLowerCase().endsWith(".mdx")) return new Uint8Array();
    return COVER_PNG;
  },
  pickLocalDirectory: async () => "/picked/folder",
  // Delay the picker so the pending state is observable in tests.
  pickLocalFiles: async () => {
    await new Promise((resolve) => setTimeout(resolve, 500));
    return ["/picked/one.mdx"];
  },
  indexLocal: async () => {
    const calls = Number((await Storage.getItem("__test.indexCalls")) ?? "0");
    await Storage.setItem("__test.indexCalls", String(calls + 1));
    if ((await Storage.getItem("__test.indexStatus")) === "pending") {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await Storage.setItem("__test.indexCompleted", "yes");
    }
    return { indexed: 1, skipped: 0, failed: 0 };
  },
  indexStatus: async () => {
    const state = (await Storage.getItem("__test.indexStatus")) ?? "ready";
    if (state === "missing") return [];
    if (state === "pending") {
      const completed = (await Storage.getItem("__test.indexCompleted")) === "yes";
      return [{ path: "/dicts", state: completed ? "ready" : "missing", entries: 7 }];
    }
    if (state === "importing" && indexStatusReads++ > 0) {
      return [{ path: "/dicts", state: "ready", entries: 7 }];
    }
    return [{ path: "/dicts", state, entries: 7 }];
  },
};

const registry = createIntegrationRegistry();
registry.registerCapability(createLocalDictionaryChannel(stubRuntime));

const collection = createChannelCollection({
  capability: "dictionary",
  storage: Storage,
  storageKey: LOCAL_DICTIONARY_TEST_STORAGE_KEY,
  vault: createCredentialVault({ storage: Storage, namespace: "secret.dictionary.local-test" }),
  definitions: () => registry.capabilities("dictionary"),
  policy: { enableOnFirstSave: true, requireReadableCredentialOnEnable: true },
});

function HarnessApp() {
  const selected = signal<string | null>(null);
  let openAdd: (() => void) | null = null;

  return (
    <View class="flex-1 gap-3 p-4">
      <Text testID="settings-local-order">{collection.order().join(",")}</Text>
      <Button
        testID="settings-local-add"
        size="sm"
        variant="outline"
        label={t("settings.capabilities.addChannel")}
        onPress={() => openAdd?.()}
      />
      <If when={selected() !== null}>
        <Button
          testID="settings-local-back"
          label={t("settings.sections.dictionary")}
          onPress={() => selected.set(null)}
        />
      </If>
      <CapabilitySection
        capability="dictionary"
        testIdPrefix="settings-local"
        registry={registry}
        collection={collection}
        labels={{
          titleKey: "settings.dictionary.title",
          addKey: "settings.capabilities.addChannel",
          emptyKey: "settings.dictionary.emptyTitle",
          priorityHintKey: "settings.dictionary.priorityHint",
          showChannelRoles: false,
        }}
        compact={false}
        selected={selected()}
        onSelect={(id) => selected.set(id)}
        hostServices={{}}
        onRegisterAddTrigger={(open) => {
          openAdd = open;
          return () => {
            if (openAdd === open) openAdd = null;
          };
        }}
      />
    </View>
  );
}

void (async () => {
  await loadLanguage();
  await collection.load();
  mount(HarnessApp);
})();
