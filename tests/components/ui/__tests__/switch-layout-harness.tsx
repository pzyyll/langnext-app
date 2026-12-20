import { mount, signal, Text, View } from "nsh";
import { Switch } from "../../../../src/components/ui/switch";

function SwitchLayoutHarness() {
  const longChecked = signal(false);
  return (
    <View class="w-80 gap-2 p-3">
      <Switch
        testID="switch-long"
        labelTestID="switch-long-label"
        label="同时撤销此应用的 Google 访问权限（其他设备可能需要重新连接）"
        checked={longChecked()}
        onChange={(checked: boolean) => longChecked.set(checked)}
      />
      <View testID="switch-inline-row" class="w-full flex-row items-center justify-between gap-2">
        <Text class="text-sm text-foreground">Inline switch</Text>
        <Switch
          testID="switch-inline"
          labelTestID="switch-inline-label"
          variant="inline"
          label="Enabled"
          checked={false}
          onChange={() => {}}
        />
      </View>
      <Switch
        testID="switch-short"
        labelTestID="switch-short-label"
        label="自动同步"
        checked={false}
        onChange={() => {}}
      />
    </View>
  );
}

mount(() => <SwitchLayoutHarness />);
