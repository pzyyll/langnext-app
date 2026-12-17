import { Window, displays } from "nsh/desktop";
import { mount, signal, Text, View } from "nsh";
import { ScreenSelectionSurface } from "../../../../src/features/screen-capture/selection-overlay";

function Harness() {
  const answer = signal("none");
  return [
    <ScreenSelectionSurface
      displays={displays()}
      accentColor="#ff3b30"
      textColor="#ffffff"
      backdropColor="#000000"
      onConfirm={(selection) =>
        answer.set(
          `confirm:${selection.origin.x},${selection.origin.y},${selection.size.width},${selection.size.height}`,
        )
      }
      onCancel={() => answer.set("cancel")}
    />,
    <Window id="harness" title="Screen Selection Harness" defaultSize={{ width: 480, height: 140 }}>
      <View class="gap-2 p-4">
        <Text testID="selection-count">{`count:${displays().length}`}</Text>
        <Text testID="selection-answer">{answer()}</Text>
        <Text testID="selection-display">{`display:${displays()[0]?.id ?? "none"}`}</Text>
      </View>
    </Window>,
  ];
}

mount(() => <Harness />);
