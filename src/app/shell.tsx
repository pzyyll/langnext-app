import {
  appInfo,
  cleanup,
  computed,
  effect,
  platform,
  signal,
  Text,
  untracked,
  View,
  type ViewRef,
} from "nsh";
import {
  Application,
  Menu,
  currentWindow,
  displays,
  Tray,
  Window,
  type MenuItem,
  type TrayOptions,
} from "nsh/desktop";
import { t } from "nsh/i18n";
import trayIcon from "../../assets/logos/icon.svg";
import { AppMenu } from "../components/app-menu";
import { PageSurface } from "../components/layout/page-surface";
import type { NavigationLeaveGuard } from "../components/layout/navigation-leave-guard";
import { Sidebar, startPage, type SidebarPage } from "../components/sidebar";
import { Button } from "../components/ui/button";
import { Icon } from "../components/ui/icon";
import { toast, ToastViewport } from "../components/ui/toast";
import { buildTooltip } from "../components/ui/tooltip";
import { DocumentTranslationPage } from "../features/document-translation/page";
import { createPlatformDocumentSession } from "../features/document-translation/platform";
import { documentPreferences } from "../features/document-translation/preferences";
import type { DocumentSessionView } from "../features/document-translation/session";
import { ImageTranslationPage } from "../features/image-translation/page";
import { createPlatformImageSession, imageHistory } from "../features/image-translation/platform";
import { imagePreferences } from "../features/image-translation/preferences";
import type { ImageSessionView } from "../features/image-translation/session";
import {
  activeIntegrationSection,
  activeIntegrationSectionLabelKey,
  IntegrationsPage,
  selectIntegrationSection,
} from "../features/integrations/page";
import { onConfigurationReloaded } from "../framework/configuration-access";
import { createIntegrationsTitleBar } from "../features/integrations/title-bar";
import { presetsStore } from "../features/presets/store";
import { activeSettingsSectionLabelKey, SettingsPage } from "../features/settings/page";
import type {
  TranslationShortcutBinding,
  TranslationShortcutSettings,
} from "../features/settings/shortcuts";
import { appFontStyle } from "../features/settings/font";
import { silentLaunch } from "../features/settings/silent-launch";
import { transparency } from "../features/settings/transparency";
import {
  canDetectSelectionDrag,
  resolveSelectionHintPlacement,
  type DoubleCopyBinding,
  type PointerPressPoint,
  type SelectionGestureBinding,
  type SelectionGestureEvent,
} from "../platform/quick-translate";
import { nativeSelectionGestureBinding } from "../platform/quick-translate-native";
import {
  registerSelectionHintRuntime,
  selectionHintActive,
  selectionHintError,
} from "../features/settings/selection-hint";
import { canCaptureScreen } from "../platform/screen-capture";
import { ScreenSelectionSurface } from "../features/screen-capture/selection-overlay";
import {
  finishScreenSelection,
  screenSelectionOpen,
  screenSelectionTheme,
} from "./screen-selection";
import {
  createQuickTranslateController,
  QuickTranslateWindow,
  registerQuickTranslateDoubleCopy,
  registerTranslationShortcuts,
  type QuickTranslateControllerOptions,
} from "./quick-translate";
import {
  SELECTION_HINT_SIZE,
  SelectionHintWindow,
  type SelectionHintCandidate,
} from "./selection-hint";

/** The app bar's height, which the platform centers the system's window
 * controls in: the same value as `window.titleBar.height` in nsh.json. */
const TITLE_BAR_HEIGHT = 40;

/** The main window's content size: the same value as `window.defaultSize` in
 * nsh.json, which a hot reload that opens the window again does not read. */
const MAIN_WINDOW_SIZE = { width: 1040, height: 720 };

/** The least content size it takes: `window.minSize` in nsh.json. */
const MAIN_WINDOW_MIN_SIZE = { width: 720, height: 520 };

export interface AppShellProps {
  globalShortcut?: TranslationShortcutBinding;
  doubleCopy?: DoubleCopyBinding;
  /** Left-button presses and possible text drags; unregistered until the opt-in is on. */
  selectionGesture?: SelectionGestureBinding;
  trayModule?: Pick<typeof Tray, "set">;
  platformOs?: string;
  quickTranslateOptions?: QuickTranslateControllerOptions;
}

export interface ShellTrayOptions {
  /** Opens the Quick Translate popup over the clipboard text. */
  onQuickTranslate: () => void;
  onScreenshotTranslate: () => void;
  /** Hides the Screenshot Translate item where the platform has no screen selection. */
  canScreenshotTranslate: boolean;
}

export function buildShellTrayOptions(options: ShellTrayOptions): TrayOptions {
  return {
    icon: trayIcon,
    tooltip: t("app.name"),
    onClick: () => Window.get("main")?.focus(),
    menu: [
      { label: t("tray.quickTranslate"), onSelect: options.onQuickTranslate },
      options.canScreenshotTranslate && {
        label: t("tray.screenshotTranslate"),
        onSelect: options.onScreenshotTranslate,
      },
      { label: t("tray.exit"), onSelect: () => Application.quit() },
    ],
  };
}

/** macOS draws the application menu in the system bar, where the app menu leads it. */
function useApplicationMenu(currentOs: string) {
  effect(() => {
    if (currentOs !== "macos") return;
    const items: MenuItem[] = [
      {
        label: appInfo().name ?? "",
        submenu: [
          { role: "about" },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "showAll" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      {
        label: t("app.menu.edit"),
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "selectAll" },
        ],
      },
      {
        label: t("app.menu.window"),
        submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "close" }],
      },
    ];
    Menu.setApplicationMenu(items);
    return () => Menu.setApplicationMenu(null);
  });
}

export function AppShell(props: AppShellProps) {
  const quickTranslate = createQuickTranslateController(props.quickTranslateOptions);
  const trayApi = props.trayModule ?? Tray;
  const currentOs = props.platformOs ?? platform.os;

  // The popup's global press monitor runs only while it is open: disposal tears down the window.
  cleanup(() => quickTranslate.dispose());

  effect(() => {
    const options = buildShellTrayOptions({
      onQuickTranslate: () => quickTranslate.open(),
      onScreenshotTranslate: () => void quickTranslate.startOcr(),
      canScreenshotTranslate: canCaptureScreen(currentOs),
    });
    untracked(() => trayApi.set(options));
  });
  useApplicationMenu(currentOs);
  const shortcuts = registerTranslationShortcuts(quickTranslate, props.globalShortcut, currentOs);
  registerQuickTranslateDoubleCopy(
    quickTranslate,
    props.doubleCopy,
    currentOs,
    shortcuts?.isRecordingInForeground,
  );

  const selectionHint = signal<SelectionHintCandidate | null>(null);
  const selectionHintPress = signal<PointerPressPoint | null>(null);

  // The hint shows only where a display resolves; the press that began the drag never dismisses it.
  const handleSelectionGesture = (event: SelectionGestureEvent) => {
    if (event.kind === "press") {
      selectionHintPress.set(event.press);
      return;
    }
    const placement = resolveSelectionHintPlacement(event.release, displays(), SELECTION_HINT_SIZE);
    if (placement === null) return;
    selectionHintPress.set(null);
    selectionHint.set({ release: event.release, target: event.target, ...placement });
  };

  /** Starts the one listener the opt-in allows; a refusal leaves the feature off. */
  const startSelectionGesture = (): (() => void) => {
    if (props.selectionGesture) {
      return props.selectionGesture.onSelectionGesture(handleSelectionGesture);
    }
    if (!canDetectSelectionDrag(currentOs)) {
      throw new Error("Selection drag monitoring is not available on this platform.");
    }
    return nativeSelectionGestureBinding.onSelectionGesture(handleSelectionGesture);
  };

  const stopSelectionHint = registerSelectionHintRuntime({
    os: currentOs,
    start: startSelectionGesture,
  });
  const stopSelectionHintQuit = Application.on("quit", stopSelectionHint);
  cleanup(() => {
    stopSelectionHintQuit();
    stopSelectionHint();
    selectionHint.set(null);
  });

  // Disabling the opt-in hides a hint the stopped listener left behind.
  effect(() => {
    if (!selectionHintActive()) untracked(() => selectionHint.set(null));
  });

  // A listener that cannot start says so once, after the first frame can show the toast.
  let reportedSelectionHintError: string | null = null;
  effect(() => {
    const message = selectionHintError();
    if (message === null || message === reportedSelectionHintError) return;
    reportedSelectionHintError = message;
    const timer = setTimeout(() => toast.error(message), 0);
    cleanup(() => clearTimeout(timer));
  });

  // Quick Translate or its screenshot workflow takes the screen from the hint.
  effect(() => {
    if (selectionHint() === null) return;
    if (quickTranslate.isOpen() || quickTranslate.ocrState().phase !== "idle") {
      untracked(() => selectionHint.set(null));
    }
  });

  return [
    // A hot update that re-renders this component opens the window again.
    // nsh.json's `window` defaults only reach the first window of a run, so
    // the window carries them here to keep its title bar, size and backdrop.
    <Window
      id="main"
      title={t("app.name")}
      defaultSize={MAIN_WINDOW_SIZE}
      minSize={MAIN_WINDOW_MIN_SIZE}
      defaultPosition="center"
      backdrop="popover"
      titleBar={{ style: "hidden", height: TITLE_BAR_HEIGHT }}
    >
      <MainWindow platformOs={currentOs} shortcuts={shortcuts?.settings} />
    </Window>,
    <SelectionHintWindow
      hint={selectionHint}
      press={selectionHintPress}
      onTranslate={(target) => {
        void quickTranslate.activateSelectionFromHint(target);
      }}
      onDismiss={() => selectionHint.set(null)}
    />,
    <QuickTranslateWindow controller={quickTranslate} />,
    <If when={screenSelectionOpen()}>
      <ScreenSelectionSurface
        displays={displays()}
        accentColor={screenSelectionTheme().accentColor}
        textColor={screenSelectionTheme().textColor}
        backdropColor={screenSelectionTheme().backdropColor}
        onConfirm={(selection) => finishScreenSelection(selection)}
        onCancel={() => finishScreenSelection(null)}
      />
    </If>,
  ];
}

function TitleBarActionButton(props: {
  testID: string;
  label: string;
  disabled: boolean;
  onRef: (node: ViewRef | null) => void;
  onPress: () => void;
}) {
  cleanup(() => props.onRef(null));

  return (
    <Button
      testID={props.testID}
      ref={(node) => props.onRef(node)}
      variant="primary"
      size="xs"
      disabled={props.disabled}
      accessibilityLabel={props.label}
      onPress={() => props.onPress()}
      class="shrink-0 px-2.5"
    >
      <Icon name="plus" tone="primary-foreground" class="size-3.5" />
      <Text class="text-xs font-medium text-primary-foreground">{props.label}</Text>
    </Button>
  );
}

function MainWindow(props: { platformOs: string; shortcuts?: TranslationShortcutSettings }) {
  const win = currentWindow();
  const caption = computed(() => win.titleBar());
  effect(() => win.set({ backdrop: transparency() ? "popover" : "none" }));
  // Every way of closing the main window keeps the app in the background: the
  // close button, Alt+F4, the taskbar and the window menu hide it. Only the
  // tray's Exit quits, and the tray icon brings the window back.
  win.set({ closeOnPress: false });
  win.on("closePress", () => win.hide());
  effect(() => {
    // A declared window opens visible. Hide a silent launch once and leave it
    // to the tray; show a normal launch. Read once, so toggling the setting
    // later never shows a window the user hid.
    const silent = untracked(silentLaunch);
    if (silent) win.hide();
    else win.show();
  });

  const page = signal<SidebarPage>(startPage);
  let publishDocument: (view: DocumentSessionView) => void = () => {};
  const documents = createPlatformDocumentSession(() => {
    publishDocument(documents.session.view());
  });
  // Startup loaded the saved choices before this shell mounted.
  documents.session.restorePreferences(documentPreferences.snapshot());
  const documentView = signal(documents.session.view());
  publishDocument = (view) => documentView.set(view);
  effect(() => {
    presetsStore.records();
    untracked(() => documents.session.refresh());
  });

  let publishImage: (view: ImageSessionView) => void = () => {};
  const images = createPlatformImageSession(imageHistory(), () => {
    publishImage(images.session.view());
  });
  // Startup loaded the saved choices before this shell mounted.
  images.session.restorePreferences(imagePreferences.snapshot());
  const stopConfigReload = onConfigurationReloaded(() => {
    documents.session.restorePreferences(documentPreferences.snapshot());
    documents.session.refresh();
    images.session.restorePreferences(imagePreferences.snapshot());
  });
  cleanup(stopConfigReload);
  const imageView = signal(images.session.view());
  publishImage = (view) => imageView.set(view);
  let activeLeaveGuard: NavigationLeaveGuard | null = null;
  const integrationsTitleBar = createIntegrationsTitleBar();

  const registerLeaveGuard = (guard: NavigationLeaveGuard) => {
    activeLeaveGuard = guard;
    return () => {
      if (activeLeaveGuard === guard) {
        activeLeaveGuard = null;
      }
    };
  };

  const navigateTo = (nextPage: SidebarPage, afterProceed?: () => void) => {
    const proceed = () => {
      const shouldResetIntegrations = page() !== nextPage || afterProceed !== undefined;
      afterProceed?.();
      if (shouldResetIntegrations) {
        integrationsTitleBar.resetSubDetail();
      }
      if (page() !== nextPage) page.set(nextPage);
    };
    if (page() === nextPage) {
      proceed();
      return;
    }
    if (activeLeaveGuard && !activeLeaveGuard(proceed)) {
      return;
    }
    proceed();
  };

  const integrationTitleExtras = () =>
    page() === "integrations" ? integrationsTitleBar.view(activeIntegrationSection()) : null;

  const selectDocuments = () => {
    documents.session.refresh();
    navigateTo("document-translation");
  };
  const selectImages = () => navigateTo("image-translation");
  const selectIntegrations = () => navigateTo("integrations");
  const selectOcrSettings = () => navigateTo("integrations", () => selectIntegrationSection("ocr"));
  const selectPresets = () => navigateTo("integrations", () => selectIntegrationSection("presets"));
  const selectSettings = () => navigateTo("settings");

  return (
    <View
      class="flex-1 bg-sidebar"
      classList={{ "bg-sidebar/80": transparency() }}
      style={appFontStyle()}
    >
      <View
        testID="title-bar"
        desktop={{ windowDrag: true }}
        class="flex-row items-center"
        // Native caption insets determine the height and leave room for system buttons.
        style={{
          height: Math.max(TITLE_BAR_HEIGHT, caption().height),
          paddingLeft: caption().left,
          paddingRight: caption().right + 8,
        }}
      >
        <View class="w-14 shrink-0 items-center">
          <AppMenu />
        </View>
        <View testID="title-bar-context" class="min-w-0 flex-1 flex-row items-center gap-1.5">
          <If when={page() === "document-translation"}>
            <Text
              testID="title-bar-title"
              role="header"
              class="min-w-0 truncate text-sm font-semibold text-foreground"
            >
              {t("documentTranslation.title")}
            </Text>
          </If>
          <If when={page() === "image-translation"}>
            <Text
              testID="title-bar-title"
              role="header"
              class="min-w-0 truncate text-sm font-semibold text-foreground"
            >
              {t("imageTranslation.title")}
            </Text>
          </If>
          <If when={page() === "integrations"}>
            <Text
              testID="title-bar-parent"
              class="shrink-0 text-sm font-medium text-sidebar-foreground"
            >
              {t("integrations.title")}
            </Text>
            <Icon name="chevron-right" tone="muted-foreground" class="size-3.5 shrink-0" />
            <Text
              testID="title-bar-title"
              role="header"
              class="min-w-0 truncate text-sm font-semibold text-foreground"
            >
              {t(activeIntegrationSectionLabelKey())}
            </Text>
            <Each
              of={integrationTitleExtras()?.info ? [integrationTitleExtras()!.info!] : []}
              key={(item) => item.testID}
            >
              {(info) => (
                <View
                  desktop={{ windowDrag: false }}
                  testID={info().testID}
                  accessibilityLabel={info().hint}
                  tooltip={buildTooltip(info().hint, "bottom", {
                    align: "start",
                    disabled: info().disabled,
                  })}
                  class="shrink-0 items-center justify-center p-1"
                >
                  <Icon name="info" tone="muted-foreground" class="size-4" />
                </View>
              )}
            </Each>
          </If>
          <If when={page() === "settings"}>
            <Text
              testID="title-bar-parent"
              class="shrink-0 text-sm font-medium text-sidebar-foreground"
            >
              {t("settings.title")}
            </Text>
            <Icon name="chevron-right" tone="muted-foreground" class="size-3.5 shrink-0" />
            <Text
              testID="title-bar-title"
              role="header"
              class="min-w-0 truncate text-sm font-semibold text-foreground"
            >
              {t(activeSettingsSectionLabelKey())}
            </Text>
          </If>
        </View>
        <Each
          of={integrationTitleExtras()?.action ? [integrationTitleExtras()!.action!] : []}
          key={(item) => item.testID}
        >
          {(action) => (
            <View desktop={{ windowDrag: false }} class="ml-2 shrink-0">
              <TitleBarActionButton
                testID={action().testID}
                label={action().label}
                disabled={action().disabled}
                onRef={action().onRef}
                onPress={action().onPress}
              />
            </View>
          )}
        </Each>
      </View>
      <View class="flex-1 flex-row">
        <Sidebar
          page={page()}
          onSelectDocuments={selectDocuments}
          onSelectImages={selectImages}
          onSelectIntegrations={selectIntegrations}
          onSelectSettings={selectSettings}
        />
        <If when={page() === "document-translation"}>
          <PageSurface testID="document-translation-page">
            <DocumentTranslationPage
              view={documentView()}
              session={documents.session}
              files={documents.files}
              onOpenPresets={selectPresets}
            />
          </PageSurface>
        </If>
        <If when={page() === "image-translation"}>
          <PageSurface testID="image-translation-page">
            <ImageTranslationPage
              view={imageView()}
              session={images.session}
              files={images.files}
              onOpenOcrSettings={selectOcrSettings}
              onOpenPresets={selectPresets}
            />
          </PageSurface>
        </If>
        <If when={page() === "integrations"}>
          <PageSurface testID="integrations-page" layout="split">
            <IntegrationsPage
              platformOs={props.platformOs}
              titleBar={integrationsTitleBar}
              onRegisterLeaveGuard={registerLeaveGuard}
            />
          </PageSurface>
        </If>
        <If when={page() === "settings"}>
          <PageSurface testID="settings-page" layout="split">
            <SettingsPage
              platformOs={props.platformOs}
              shortcuts={props.shortcuts}
              onManageModels={() =>
                navigateTo("integrations", () => selectIntegrationSection("models"))
              }
            />
          </PageSurface>
        </If>
      </View>
      <ToastViewport />
    </View>
  );
}
