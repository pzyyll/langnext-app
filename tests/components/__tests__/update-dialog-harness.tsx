import { View } from "nsh";
import { mount } from "nsh";
import type { AppUpdate } from "nsh/updater";
import { Button } from "../../../src/components/ui/button";
import { createUpdateController, UpdateDialog } from "../../../src/components/update-dialog";

const SAMPLE_UPDATE: AppUpdate = {
  version: "0.2.0",
  notes: "## Release\n\n- Theme fix",
  url: "https://example.com/Langnext-0.2.0.zip",
  canInstall: true,
  shell: false,
};

function Harness() {
  let resolveDownload: (() => void) | null = null;

  const controller = createUpdateController({
    checkForUpdate: async () => SAMPLE_UPDATE,
    downloadUpdate: (onProgress) => {
      // The dialog covers the harness controls, so progress arrives on its own.
      setTimeout(() => onProgress?.({ received: 5 * 1024 * 1024, total: 10 * 1024 * 1024 }), 20);
      return new Promise<void>((resolve) => {
        resolveDownload = resolve;
      });
    },
    installAndRestart: async () => {},
    installOnQuit: async () => {},
    shellInfo: () => ({ version: "0.1.0", build: 1, nshVersion: "0.9.0", packages: false }),
    openUrl: async () => ({ opened: true }),
  });

  return (
    <View class="flex-1 bg-background p-4">
      <Button testID="harness-open" label="Open" onPress={() => controller.startCheck("en")} />
      <Button testID="harness-finish" label="Finish" onPress={() => resolveDownload?.()} />
      <UpdateDialog controller={controller} />
    </View>
  );
}

mount(Harness);
