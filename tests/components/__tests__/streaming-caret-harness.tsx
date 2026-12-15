import { View, mount, signal } from "nsh";
import { Button } from "../../../src/components/ui/button";
import { TranslationOutput } from "../../../src/components/ui/translation-output";

const text = signal("**Bonjour** tout le monde");
const streaming = signal(true);

function StreamingCaretHarness() {
  return (
    <View class="gap-3 p-4 text-foreground">
      <TranslationOutput
        testID="streaming-output"
        text={text()}
        markdownEnabled={true}
        streaming={streaming()}
      />
      <Button
        testID="harness-toggle-streaming"
        size="sm"
        label="toggle"
        onPress={() => streaming.set(!streaming())}
      />
    </View>
  );
}

mount(() => <StreamingCaretHarness />);
