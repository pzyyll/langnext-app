import { afterEach, expect, test } from "nsh/test";
import cubeIcon from "../../../assets/icons/cube-outline.svg";
import {
  createIntegrationRegistry,
  setIntegrationRegistry,
  type CapabilityChannelDefinition,
  type ChannelBinding,
  type ChannelBindingStore,
} from "../../../src/framework/integrations";
import type { WordbookEntryInput, WordbookResult } from "../../../src/integrations/wordbook/types";
import { collectWordbookEntry } from "../../../src/features/wordbook/collect";
import { wordbookDestinations } from "../../../src/features/wordbook/destinations";

const entry = (overrides: Partial<WordbookEntryInput> = {}): WordbookEntryInput => ({
  sourceText: "Hello",
  translatedText: "你好",
  isCurrent: () => true,
  ...overrides,
});

function binding(enabled: boolean): ChannelBinding {
  return { enabled, configured: true, config: { ready: true }, credentialRef: null };
}

interface FakeOptions {
  id: string;
  binding: ChannelBinding | null;
  submissions: string[];
  ready?: boolean;
  outcome?: WordbookResult;
  afterReady?: () => void;
  afterSubmit?: () => Promise<void>;
}

interface FakeDestination {
  definition: CapabilityChannelDefinition<unknown, WordbookEntryInput, WordbookResult>;
  setBinding(binding: ChannelBinding | null): void;
}

/** One test-only wordbook destination whose store holds a binding the test can change. */
function fakeChannel(options: FakeOptions): FakeDestination {
  let current = options.binding;
  const store: ChannelBindingStore = {
    load: async () => current,
    save: async () => ({ ok: true }),
    setEnabled: async (enabled) => {
      current = current === null ? null : { ...current, enabled };
      return { ok: true };
    },
    readCredential: async () => null,
    loadError: () => null,
  };
  return {
    setBinding: (next) => {
      current = next;
    },
    definition: {
      id: options.id,
      capability: "wordbook",
      labelKey: "settings.wordbook.provider",
      icon: cubeIcon,
      configurable: true,
      portability: { kind: "local-only" },
      config: {
        parse: (raw) => (typeof raw === "object" && raw !== null ? raw : null),
        defaults: () => ({ ready: true }),
      },
      isConfigured: () => true,
      credential: null,
      describe: () => options.id,
      readiness: async () => {
        options.afterReady?.();
        return options.ready === false ? { ready: false, reason: "not ready" } : { ready: true };
      },
      execute: async (_binding, input) => {
        if (!(await input.isCurrent())) {
          return { ok: false, failure: "notCurrent", message: "The destination changed." };
        }
        options.submissions.push(options.id);
        await options.afterSubmit?.();
        return options.outcome ?? { ok: true };
      },
      failureKey: () => null,
      bindingStore: store,
    },
  };
}

async function load(channels: FakeOptions[]): Promise<Map<string, FakeDestination>> {
  const registry = createIntegrationRegistry();
  const fakes = new Map<string, FakeDestination>();
  for (const options of channels) {
    const fake = fakeChannel(options);
    fakes.set(options.id, fake);
    registry.registerCapability(fake.definition);
  }
  setIntegrationRegistry(registry);
  await wordbookDestinations.load();
  return fakes;
}

afterEach(() => setIntegrationRegistry(null));

test("wordbook collect: writes to the selected destination and not the first", async () => {
  const submissions: string[] = [];
  await load([
    { id: "first", binding: binding(false), submissions },
    { id: "second", binding: binding(true), submissions },
  ]);

  const result = await collectWordbookEntry(entry());

  expect(result).toEqual({ ok: true });
  expect(submissions).toEqual(["second"]);
});

test("wordbook collect: two enabled destinations select nothing", async () => {
  const submissions: string[] = [];
  await load([
    { id: "first", binding: binding(true), submissions },
    { id: "second", binding: binding(true), submissions },
  ]);

  const result = await collectWordbookEntry(entry());

  expect(result.ok).toBe(false);
  expect(submissions).toEqual([]);
});

test("wordbook collect: no registered destination submits nothing", async () => {
  const submissions: string[] = [];
  await load([]);

  const result = await collectWordbookEntry(entry());

  expect(result.ok).toBe(false);
  expect(submissions).toEqual([]);
});

test("wordbook collect: a disabled selection submits nothing", async () => {
  const submissions: string[] = [];
  await load([{ id: "anki", binding: binding(false), submissions }]);

  const result = await collectWordbookEntry(entry());

  expect(result.ok).toBe(false);
  expect(submissions).toEqual([]);
});

test("wordbook collect: a selection that changes during preflight submits nothing", async () => {
  const submissions: string[] = [];
  let change: (() => void) | null = null;
  const destination: FakeOptions = {
    id: "anki",
    binding: binding(true),
    submissions,
    afterReady: () => change?.(),
  };
  const fakes = await load([destination]);
  change = () => fakes.get("anki")!.setBinding(binding(false));

  const result = await collectWordbookEntry(entry());

  expect(result).toMatchObject({ ok: false, failure: "notCurrent" });
  expect(submissions).toEqual([]);
});

test("wordbook collect: a late reply does not mark the replacement target as collected", async () => {
  const submissions: string[] = [];
  const destinations = await load([
    {
      id: "anki",
      binding: binding(true),
      submissions,
      afterSubmit: async () => {
        destinations.get("anki")!.setBinding({ ...binding(true), config: { deck: "other" } });
        await wordbookDestinations.load();
      },
    },
  ]);

  expect(await collectWordbookEntry(entry())).toMatchObject({ ok: false, failure: "notCurrent" });
  expect(submissions).toEqual(["anki"]);
});

test("wordbook collect: an unready destination submits nothing", async () => {
  const submissions: string[] = [];
  await load([{ id: "anki", binding: binding(true), submissions, ready: false }]);

  const result = await collectWordbookEntry(entry());

  expect(result).toMatchObject({ ok: false, failure: "unavailable", message: "not ready" });
  expect(submissions).toEqual([]);
});

test("wordbook collect: an unconfirmed write is not retried", async () => {
  const submissions: string[] = [];
  await load([
    {
      id: "anki",
      binding: binding(true),
      submissions,
      outcome: { ok: false, failure: "unconfirmed", message: "Could not confirm the add." },
    },
  ]);

  const result = await collectWordbookEntry(entry());

  expect(result).toMatchObject({ ok: false, failure: "unconfirmed" });
  expect(submissions).toEqual(["anki"]);
});

test("wordbook collect: a stale entry submits nothing", async () => {
  const submissions: string[] = [];
  await load([{ id: "anki", binding: binding(true), submissions }]);

  const result = await collectWordbookEntry(entry({ isCurrent: () => false }));

  expect(result).toMatchObject({ ok: false, failure: "notCurrent" });
  expect(submissions).toEqual([]);
});
