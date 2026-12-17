import { mount, signal, Storage, Text, View } from "nsh";
import { DictionaryNative } from "langnext-native";
import type { DictionaryFullEntryReference } from "../../../../src/integrations/dictionary";
import { Button } from "../../../../src/components/ui/button";
import { createDictionaryAudio } from "../../../../src/features/quick-translate/dictionary-audio";
import {
  DictionaryFullEntry,
  dictionaryEntryTheme,
} from "../../../../src/features/quick-translate/dictionary-full-entry";
import {
  nativeDictionaryRuntime,
  type LocalDictionaryRuntime,
} from "../../../../src/platform/dictionary-native";

const FIXTURE = "ext/langnext-native/tests/fixtures/mdict/resources-v2.mdx";

function AudioProbe(props: {
  reference: DictionaryFullEntryReference;
  replacement: DictionaryFullEntryReference;
}) {
  const reference = signal(props.reference);
  const results = signal<string[]>([]);
  const report = (value: string) => results.update((items) => [...items, value]);
  const audio = createDictionaryAudio(undefined, {
    onPlaying: () => report("pronunciation started"),
  });
  const overlap = props.reference.term === "overlap-pronunciation";
  let resolveNewer = () => {};
  const newerFinished = new Promise<void>((resolve) => {
    resolveNewer = resolve;
  });
  const runtime: LocalDictionaryRuntime = {
    ...nativeDictionaryRuntime,
    async renderLinkedEntry(dictionary, term, documentId) {
      const result = await DictionaryNative.renderLinkedEntry(dictionary, term, documentId);
      if (term === "fixture-speex") {
        result.entry.html += `<script>window.addEventListener("load", function () {
          document.getElementById("speex-probe").click();
        });</script>`;
      }
      return result;
    },
    async readPronunciation(dictionary, key) {
      const bytes = await nativeDictionaryRuntime.readPronunciation(dictionary, key);
      if (overlap && /long-tone\.wav$/i.test(key)) {
        // Delay the first real archive result until the newer clip has played.
        await newerFinished;
        report("older read delivered");
      }
      return bytes;
    },
  };
  return (
    <View class="flex-1 flex-col">
      <Text>{reference().term}</Text>
      <Button
        testID="audio-switch-entry"
        label="Next entry"
        onPress={() => reference.set(props.replacement)}
      />
      <Each of={results()} key={(value) => value}>
        {(value) => <Text>{value()}</Text>}
      </Each>
      <DictionaryFullEntry
        reference={reference()}
        theme={dictionaryEntryTheme("drawer")}
        readOnly
        runtime={runtime}
        audio={{
          ...audio,
          async play(bytes, isCurrent) {
            if (overlap && bytes.length > 10_000) report("older clip reached player");
            const started = Date.now();
            const outcome = await audio.play(bytes, isCurrent);
            const elapsed = Date.now() - started;
            report(`${outcome}:${elapsed >= 5_000 ? "long" : "short"}`);
            if (overlap) resolveNewer();
            return outcome;
          },
        }}
        onFallback={report}
        onClose={() => {}}
      />
    </View>
  );
}

void (async () => {
  const term = (await Storage.getItem("__test.audio.term")) ?? "long-pronunciation";
  const result = await DictionaryNative.lookupLocal(term, [FIXTURE], [], [], false, []);
  const reference = result.hit?.fullEntry;
  const next = await DictionaryNative.lookupLocal("only-numbered", [FIXTURE], [], [], false, []);
  const replacement = next.hit?.fullEntry;
  if (!reference || !replacement) throw new Error("Missing pronunciation fixture");
  mount(() => <AudioProbe reference={reference} replacement={replacement} />);
})();
