import {
  cleanup,
  createAnimatedValue,
  effect,
  Image,
  reduceMotion,
  signal,
  Text,
  token,
  untracked,
  View,
  type ImageAsset,
  type JSX,
  type ViewProps,
} from "nsh";
import { Button, Tooltip } from "nsh/base";
import { t } from "nsh/i18n";
import documentOutlineIcon from "../../assets/icons/mdi--file-document-outline.svg";
import documentSolidIcon from "../../assets/icons/mdi--file-document.svg";
import imageOutlineIcon from "../../assets/icons/mdi--image-outline.svg";
import imageSolidIcon from "../../assets/icons/mdi--image.svg";
import puzzleOutlineIcon from "../../assets/icons/mdi--puzzle-outline.svg";
import puzzleSolidIcon from "../../assets/icons/mdi--puzzle.svg";
import settingsOutlineIcon from "../../assets/icons/mdi--settings-outline.svg";
import settingsSolidIcon from "../../assets/icons/mdi--settings.svg";
import { motion } from "./motion";

export type SidebarPage =
  | "document-translation"
  | "image-translation"
  | "integrations"
  | "settings";

/** Primary workspace tasks at the top of the rail. */
export const workspaceDestinations = [
  "document-translation",
  "image-translation",
] as const satisfies readonly SidebarPage[];

/** Main rail, top to bottom. Settings stays pinned below this list. */
export const railDestinations = [
  ...workspaceDestinations,
  "integrations",
] as const satisfies readonly SidebarPage[];

type RailDestination = (typeof railDestinations)[number];

/** The shell opens this destination, so the start page is always the first rail item. */
export const startPage: SidebarPage = railDestinations[0];

const railIcons: Record<RailDestination, { outline: ImageAsset; solid: ImageAsset }> = {
  "document-translation": { outline: documentOutlineIcon, solid: documentSolidIcon },
  "image-translation": { outline: imageOutlineIcon, solid: imageSolidIcon },
  integrations: { outline: puzzleOutlineIcon, solid: puzzleSolidIcon },
};

function railLabel(destination: RailDestination): string {
  switch (destination) {
    case "document-translation":
      return t("nav.documentTranslation");
    case "image-translation":
      return t("nav.images");
    case "integrations":
      return t("nav.integrations");
  }
}

function selectRail(props: SidebarProps, destination: RailDestination) {
  switch (destination) {
    case "document-translation":
      props.onSelectDocuments();
      return;
    case "image-translation":
      props.onSelectImages();
      return;
    case "integrations":
      props.onSelectIntegrations();
      return;
  }
}

interface SidebarProps {
  page: SidebarPage;
  onSelectDocuments: () => void;
  onSelectImages: () => void;
  onSelectIntegrations: () => void;
  onSelectSettings: () => void;
}

interface NavIconProps {
  outline: ImageAsset;
  solid?: ImageAsset;
  selected: boolean;
}

/** Draws the outline asset normally and the solid one for the current
 * destination. Both are one-color drawings, so the tint carries the state. */
function NavIcon(props: NavIconProps) {
  return (
    <Image
      src={props.selected ? (props.solid ?? props.outline) : props.outline}
      class="size-5"
      style={{
        tintColor: token(props.selected ? "sidebar-accent-foreground" : "sidebar-foreground"),
      }}
    />
  );
}

interface SidebarItemProps {
  destination: SidebarPage;
  label: string;
  selected: boolean;
  class?: string;
  onLayout?: ViewProps["onLayout"];
  onPress: () => void;
  children?: JSX.Element;
}

function SidebarItem(props: SidebarItemProps) {
  // One token pair carries every state: a sidebar-accent wash, lighter on hover,
  // full while pressed, and held for the current destination. The states belong
  // to the button, so `selected` restyles it without rebuilding the item.
  return (
    <View class={`w-full items-center ${props.class ?? ""}`} onLayout={props.onLayout}>
      <Button
        testID={`nav-${props.destination}`}
        accessibilityLabel={props.label}
        selected={props.selected}
        onPress={() => props.onPress()}
        // A transparent 1px border keeps the tile's width stable and gives the
        // selected hairline a transparent color to fade in from, instead of
        // NSH's default black border flashing while `transition-colors` runs.
        class={`group size-9 items-center justify-center rounded-sidebar border border-transparent focus-visible:ring-2 focus-visible:ring-sidebar-ring ${motion.navigationFeedback} hover:bg-sidebar-foreground/10 active:bg-sidebar-foreground/15 selected:border-border selected:bg-sidebar-accent selected:hover:bg-sidebar-accent`}
        tooltip={
          <Tooltip
            testID={`${props.destination}-tooltip`}
            placement="right"
            class={`flex-row h-8 items-center rounded-lg border border-border bg-sidebar-primary px-3 py-2 ${motion.tooltip}`}
            startingClass="opacity-0"
            endingClass="opacity-0"
          >
            <Text class="text-xs text-sidebar-primary-foreground">{props.label}</Text>
          </Tooltip>
        }
      >
        {props.children}
      </Button>
    </View>
  );
}

export function Sidebar(props: SidebarProps) {
  const indicatorY = createAnimatedValue(0);
  const indicatorReady = signal(false);
  const slots = new Map<SidebarPage, { y: number; height: number }>();
  let indicatorHeight = 0;
  let placedPage: SidebarPage | null = null;
  let lastTargetY: number | null = null;

  const syncIndicator = () => {
    const current = props.page;
    const slot = slots.get(current);
    if (!slot || indicatorHeight <= 0) return;
    const nextY = slot.y + (slot.height - indicatorHeight) / 2;
    if (placedPage === null) {
      placedPage = current;
      lastTargetY = nextY;
      indicatorY.set(nextY);
      indicatorReady.set(true);
      return;
    }
    if (placedPage === current && lastTargetY === nextY) return;
    const pageChanged = placedPage !== current;
    placedPage = current;
    lastTargetY = nextY;
    // Snap when the same destination shifts (e.g. window resize) or under reduced motion.
    if (!pageChanged || reduceMotion()) {
      indicatorY.set(nextY);
      return;
    }
    void indicatorY.timing(nextY, motion.navigationIndicator);
  };

  const updateSlot = (destination: SidebarPage, y: number, height: number) => {
    slots.set(destination, { y, height });
    if (destination === props.page) syncIndicator();
  };

  const updateIndicatorHeight = (height: number) => {
    if (height <= 0 || height === indicatorHeight) return;
    indicatorHeight = height;
    syncIndicator();
  };

  effect(() => {
    void props.page;
    untracked(() => syncIndicator());
  });

  cleanup(() => {
    void indicatorY.stop();
  });

  return (
    <View
      testID="sidebar"
      role="navigation"
      accessibilityLabel={t("nav.label")}
      class="relative w-14 items-center py-3"
    >
      <View
        testID="nav-active-indicator"
        accessibilityElementsHidden
        onLayout={({ bounds }) => updateIndicatorHeight(bounds.size.height)}
        class="pointer-events-none absolute top-0 left-0 h-5 w-1 rounded-r-full bg-brand"
        classList={{ "opacity-0": !indicatorReady() }}
        // Runtime animated value slides the single active indicator bar natively on the UI thread.
        style={{ transform: [{ translateY: indicatorY }] }}
      />
      <Each of={workspaceDestinations} key={(destination) => destination}>
        {(destination, index) => {
          const id = destination();
          const icons = railIcons[id];
          return (
            <SidebarItem
              destination={id}
              label={railLabel(id)}
              selected={props.page === id}
              class={index() > 0 ? "mt-2" : undefined}
              onLayout={({ bounds }) => updateSlot(id, bounds.origin.y, bounds.size.height)}
              onPress={() => selectRail(props, id)}
            >
              <NavIcon outline={icons.outline} solid={icons.solid} selected={props.page === id} />
            </SidebarItem>
          );
        }}
      </Each>
      <View class="my-2.5 h-px w-6 bg-sidebar-border" />
      <SidebarItem
        destination="integrations"
        label={railLabel("integrations")}
        selected={props.page === "integrations"}
        onLayout={({ bounds }) => updateSlot("integrations", bounds.origin.y, bounds.size.height)}
        onPress={() => selectRail(props, "integrations")}
      >
        <NavIcon
          outline={railIcons.integrations.outline}
          solid={railIcons.integrations.solid}
          selected={props.page === "integrations"}
        />
      </SidebarItem>
      <View class="flex-1" />
      <SidebarItem
        destination="settings"
        label={t("nav.settings")}
        selected={props.page === "settings"}
        onLayout={({ bounds }) => updateSlot("settings", bounds.origin.y, bounds.size.height)}
        onPress={() => props.onSelectSettings()}
      >
        <NavIcon
          outline={settingsOutlineIcon}
          solid={settingsSolidIcon}
          selected={props.page === "settings"}
        />
      </SidebarItem>
    </View>
  );
}
