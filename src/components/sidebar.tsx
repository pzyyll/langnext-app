import { Image, Text, token, View, type ImageAsset, type JSX } from "nsh";
import { Button, Tooltip } from "nsh/base";
import { t } from "nsh/i18n";
import cubeOutlineIcon from "../../assets/icons/mdi--cube-outline.svg";
import cubeSolidIcon from "../../assets/icons/mdi--cube.svg";
import profileOutlineIcon from "../../assets/icons/mdi--list-box-outline.svg";
import profileSolidIcon from "../../assets/icons/mdi--list-box.svg";
import documentOutlineIcon from "../../assets/icons/mdi--file-document-outline.svg";
import documentSolidIcon from "../../assets/icons/mdi--file-document.svg";
import imageOutlineIcon from "../../assets/icons/mdi--image-outline.svg";
import imageSolidIcon from "../../assets/icons/mdi--image.svg";
import settingsOutlineIcon from "../../assets/icons/mdi--settings-outline.svg";
import settingsSolidIcon from "../../assets/icons/mdi--settings.svg";
import { motion } from "./motion";

export type SidebarPage =
  | "document-translation"
  | "image-translation"
  | "models"
  | "presets"
  | "settings";

/** Main rail, top to bottom. Settings stays pinned below this list. */
export const railDestinations = [
  "document-translation",
  "image-translation",
  "models",
  "presets",
] as const satisfies readonly SidebarPage[];

type RailDestination = (typeof railDestinations)[number];

/** The shell opens this destination, so the start page is always the first rail item. */
export const startPage: SidebarPage = railDestinations[0];

const railIcons: Record<RailDestination, { outline: ImageAsset; solid: ImageAsset }> = {
  "document-translation": { outline: documentOutlineIcon, solid: documentSolidIcon },
  "image-translation": { outline: imageOutlineIcon, solid: imageSolidIcon },
  models: { outline: cubeOutlineIcon, solid: cubeSolidIcon },
  presets: { outline: profileOutlineIcon, solid: profileSolidIcon },
};

function railLabel(destination: RailDestination): string {
  switch (destination) {
    case "document-translation":
      return t("nav.documentTranslation");
    case "image-translation":
      return t("nav.images");
    case "models":
      return t("nav.models");
    case "presets":
      return t("nav.presets");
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
    case "models":
      props.onSelectModels();
      return;
    case "presets":
      props.onSelectPresets();
      return;
  }
}

interface SidebarProps {
  page: SidebarPage;
  onSelectModels: () => void;
  onSelectDocuments: () => void;
  onSelectImages: () => void;
  onSelectPresets: () => void;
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
  onPress: () => void;
  children?: JSX.Element;
}

function SidebarItem(props: SidebarItemProps) {
  // One token pair carries every state: a sidebar-accent wash, lighter on hover,
  // full while pressed, and held for the current destination. The states belong
  // to the button, so `selected` restyles it without rebuilding the item.
  return (
    <Button
      testID={`nav-${props.destination}`}
      accessibilityLabel={props.label}
      selected={props.selected}
      onPress={() => props.onPress()}
      class={`group size-9 items-center justify-center rounded-sidebar focus-visible:ring-2 focus-visible:ring-sidebar-ring ${motion.navigationFeedback} hover:bg-sidebar-foreground/10 active:bg-sidebar-foreground/15 selected:bg-sidebar-accent selected:shadow-control selected:hover:bg-sidebar-accent`}
      tooltip={
        <Tooltip
          testID={`${props.destination}-tooltip`}
          placement="right"
          class={`flex-row h-8 items-center rounded-xl border border-border bg-sidebar-primary px-3 py-2 ${motion.tooltip}`}
          startingClass="opacity-0"
          endingClass="opacity-0"
        >
          <Text class="text-xs text-sidebar-primary-foreground">{props.label}</Text>
        </Tooltip>
      }
    >
      {props.children}
    </Button>
  );
}

export function Sidebar(props: SidebarProps) {
  return (
    <View
      testID="sidebar"
      role="navigation"
      accessibilityLabel={t("nav.label")}
      class="w-14 items-center py-3.5"
    >
      <View class="items-center gap-2">
        <Each of={railDestinations} key={(destination) => destination}>
          {(destination) => {
            const id = destination();
            const icons = railIcons[id];
            return (
              <SidebarItem
                destination={id}
                label={railLabel(id)}
                selected={props.page === id}
                onPress={() => selectRail(props, id)}
              >
                <NavIcon outline={icons.outline} solid={icons.solid} selected={props.page === id} />
              </SidebarItem>
            );
          }}
        </Each>
      </View>
      <View class="flex-1" />
      <SidebarItem
        destination="settings"
        label={t("nav.settings")}
        selected={props.page === "settings"}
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
