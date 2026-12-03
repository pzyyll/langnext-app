// ABOUTME: Reports decoded images and playback from a real Windows dictionary entry.
import { mount, signal, Storage, Text, View } from "nsh";
import { DictionaryNative } from "langnext-native";
import { Button } from "../../../components/ui/button";
import type { DictionaryFullEntryReference } from "../../../integrations/dictionary";
import {
  nativeDictionaryRuntime,
  type LocalDictionaryRuntime,
} from "../../../platform/dictionary-native";
import { DictionaryFullEntry, dictionaryEntryTheme } from "../dictionary-full-entry";

const FIXTURE = "ext/langnext-native/tests/fixtures/mdict/resources-v2.mdx";

async function lookup(term: string) {
  const result = await DictionaryNative.lookupLocal(term, [FIXTURE], [], [], false, []);
  const reference = result.hit?.fullEntry;
  if (!reference) throw new Error(`Missing fixture: ${term}`);
  return reference;
}

function MediaProbe(props: {
  first: DictionaryFullEntryReference;
  next: DictionaryFullEntryReference;
}) {
  const reference = signal(props.first);
  const events = signal<string[]>([]);
  const report = (message: string) => events.update((log) => [...log, message]);
  let allowReplacement = () => {};
  const replacement = new Promise<void>((resolve) => {
    allowReplacement = resolve;
  });
  const runtime: LocalDictionaryRuntime = {
    ...nativeDictionaryRuntime,
    async renderLinkedEntry(dictionary, term, documentId) {
      const result = await DictionaryNative.renderLinkedEntry(dictionary, term, documentId);
      if (term !== props.first.term) {
        report("media-replacement-pending");
        await replacement;
        return result;
      }
      result.entry.html += `<script>window.addEventListener("load", function () {
        function report(name) {
          var link = document.createElement("a");
          link.href = "entry://" + name;
          document.body.appendChild(link);
          link.click();
          link.remove();
        }
        var image = document.getElementById("format-probe");
        if (image instanceof HTMLImageElement) {
          image.decode().then(function () {
            var size = image.getBoundingClientRect();
            report(size.width > 0 && size.height > 0
              ? "image-decoded-" + image.naturalWidth + "x" + image.naturalHeight
              : "image-invisible");
          }, function () { report("image-not-decoded"); });
          return;
        }
        var media = document.getElementById("media-probe");
        if (!(media instanceof HTMLMediaElement) || !media.controls) {
          report("media-control-omitted");
          return;
        }
        media.addEventListener("playing", function () { report("media-playing"); }, { once: true });
        if (media instanceof HTMLVideoElement) {
          media.requestVideoFrameCallback(function (_, frame) {
            report("media-frame-" + frame.width + "x" + frame.height);
          });
        }
        media.addEventListener("timeupdate", function check() {
          if (media.currentTime < 0.3) return;
          report("media-advanced");
          media.removeEventListener("timeupdate", check);
        });
        media.addEventListener("pause", function () {
          var stoppedAt = media.currentTime;
          setTimeout(function () {
            if (media.paused && media.currentTime === stoppedAt) report("media-paused");
          }, 150);
        }, { once: true });
        media.addEventListener("ended", function () { report("media-ended"); }, { once: true });
        media.addEventListener("error", function () { report("media-error"); }, { once: true });
        report(media.autoplay ? "media-autoplay" : "media-controlled");
      });</script>`;
      return result;
    },
  };
  return (
    <View testID="media-test-surface" class="flex-1 flex-col" onPress={() => {}}>
      <Text>{reference().term}</Text>
      <Button
        testID="media-switch-entry"
        label="Next entry"
        onPress={() => reference.set(props.next)}
      />
      <If when={events().includes("media-replacement-pending")}>
        <Button
          testID="media-show-replacement"
          label="Show next entry"
          onPress={allowReplacement}
        />
      </If>
      <DictionaryFullEntry
        reference={reference()}
        theme={dictionaryEntryTheme("drawer")}
        readOnly
        runtime={runtime}
        onClose={() => {}}
        onLink={({ key }) => {
          if (key) report(key);
        }}
        onFallback={report}
      />
      <Each of={events()} key={(value) => value}>
        {(value) => <Text>{value()}</Text>}
      </Each>
    </View>
  );
}

void (async () => {
  const term = (await Storage.getItem("__test.media.term")) ?? "inline-audio";
  const [first, next] = await Promise.all([lookup(term), lookup("only-numbered")]);
  mount(() => <MediaProbe first={first} next={next} />);
})();
