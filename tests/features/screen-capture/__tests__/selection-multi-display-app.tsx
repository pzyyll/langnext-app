import { Window, type Display } from "nsh/desktop";
import { mount, signal, Text, View } from "nsh";
import { ScreenSelectionSurface } from "../../../../src/features/screen-capture/selection-overlay";

/** A primary display and one to its left, whose screen origin is negative. */
const DISPLAYS: Display[] = [
  {
    id: "primary",
    bounds: { origin: { x: 0, y: 0 }, size: { width: 1440, height: 900 } },
    visibleBounds: { origin: { x: 0, y: 25 }, size: { width: 1440, height: 875 } },
    primary: true,
    name: "Primary",
    scaleFactor: 2,
    cutouts: [],
  },
  {
    id: "left",
    bounds: { origin: { x: -1600, y: -200 }, size: { width: 1600, height: 1000 } },
    visibleBounds: { origin: { x: -1600, y: -175 }, size: { width: 1600, height: 975 } },
    primary: false,
    name: "Left",
    scaleFactor: 2,
    cutouts: [],
  },
];

function Harness() {
  const answer = signal("none");
  return [
    <ScreenSelectionSurface
      displays={DISPLAYS}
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
    <Window id="harness" title="Multi Display Harness" defaultSize={{ width: 480, height: 140 }}>
      <View class="gap-2 p-4">
        <Text testID="selection-answer">{answer()}</Text>
      </View>
    </Window>,
  ];
}

mount(() => <Harness />);
