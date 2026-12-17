import { mount, signal, Text, View } from "nsh";
import { Button } from "../../../../src/components/ui/button";
import { TranslatingDots } from "../../../../src/components/ui/translating-dots";

const shown = signal(true);

function TranslatingDotsHarness() {
  return (
    <View class="bg-surface-subtle p-4 text-foreground">
      <If when={shown()}>
        <View class="flex-row items-start">
          <Text testID="translating-label" class="text-xs text-muted-foreground">
            正在翻译
          </Text>
          <TranslatingDots testID="translating-dots" />
        </View>
      </If>
      <Button
        testID="harness-toggle-dots"
        size="sm"
        label="toggle dots"
        onPress={() => shown.set(!shown())}
      />
    </View>
  );
}

mount(() => <TranslatingDotsHarness />);
