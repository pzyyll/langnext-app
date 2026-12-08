import { View } from "nsh";
import { mount } from "nsh";
import type { AppUpdate, UpdateProgress } from "nsh/updater";
import { Button } from "../ui/button";
import { createUpdateController, UpdateDialog } from "../update-dialog";

const SAMPLE_UPDATE: AppUpdate = {
  version: "0.2.0",
  notes: "## Release\n\n- Theme fix",
  url: "https://example.com/Langnext-0.2.0.zip",
  canInstall: true,
  shell: false,
};

function Harness() {
  let resolveDownload: (() => void) | null = null;
  let emitProgress: ((progress: UpdateProgress) => void) | null = null;

  const controller = createUpdateController({
    checkForUpdate: async () => SAMPLE_UPDATE,
    downloadUpdate: (onProgress) => {
      emitProgress = onProgress ?? null;
      return new Promise<void>((resolve) => {
        resolveDownload = resolve;
      });
    },
    installAndRestart: async () => {},
    installOnQuit: async () => {},
    shellInfo: () => ({ version: "0.1.0", build: 1, nshVersion: "0.8.0", packages: false }),
    openUrl: async () => ({ opened: true }),
  });

  return (
    <View class="flex-1 bg-background p-4">
      <Button testID="harness-open" label="Open" onPress={() => controller.startCheck("en")} />
      <Button
        testID="harness-progress"
        label="Progress"
        onPress={() => emitProgress?.({ received: 5 * 1024 * 1024, total: 10 * 1024 * 1024 })}
      />
      <Button testID="harness-finish" label="Finish" onPress={() => resolveDownload?.()} />
      <UpdateDialog controller={controller} />
    </View>
  );
}

mount(Harness);
