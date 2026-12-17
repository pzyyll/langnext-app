import { host, mount, signal, Text, View } from "nsh";
import { initializeAiModules } from "../../../../src/app/ai-setup";
import { loadModelsState } from "../../../../src/features/models/store";
import { loadLanguage } from "../../../../src/features/settings/language";
import {
  recognizeImageLayout,
  type ImageLayoutChannels,
  type ImageLayoutOutcome,
} from "../../../../src/features/ocr/layout";
import { ocrChannels } from "../../../../src/features/ocr/store";

initializeAiModules();

interface HarnessParams {
  pngBase64?: string;
  /** Answer the second binding read with a text-only mode, as a settings change would. */
  mutateBinding?: boolean;
  abortAfterMs?: number;
}

/** A pass-through collection whose later reads report a changed Baidu mode. */
function afterTheFirstRead(mutate: boolean): ImageLayoutChannels {
  if (!mutate) return ocrChannels;
  let reads = 0;
  return {
    order: () => ocrChannels.order(),
    definition: (id) => ocrChannels.definition(id),
    readCredential: (ref) => ocrChannels.readCredential(ref),
    binding: (id) => {
      reads += 1;
      const binding = ocrChannels.binding(id);
      if (id !== "baidu" || binding === null || reads === 1) return binding;
      return { ...binding, config: { ...(binding.config as object), operation: "general_basic" } };
    },
  };
}

function LayoutHarnessApp() {
  const params = host.params as HarnessParams;
  const status = signal("running");
  const outcomeJson = signal("");

  void (async () => {
    try {
      await loadLanguage();
      await loadModelsState();
      await ocrChannels.load();
      const controller = new AbortController();
      if (params.abortAfterMs !== undefined) {
        setTimeout(() => controller.abort(), params.abortAfterMs);
      }
      const bytes = Uint8Array.from(Buffer.from(params.pngBase64 ?? "", "base64"));
      const outcome: ImageLayoutOutcome = await recognizeImageLayout(bytes, {
        signal: controller.signal,
        channels: afterTheFirstRead(params.mutateBinding === true),
      });
      outcomeJson.set(JSON.stringify(outcome));
      status.set("done");
    } catch (error) {
      outcomeJson.set(JSON.stringify({ status: "threw", message: String(error) }));
      status.set("error");
    }
  })();

  return (
    <View class="p-4">
      <Text testID="layout-status">{status()}</Text>
      <Text testID="layout-outcome">{outcomeJson()}</Text>
    </View>
  );
}

mount(LayoutHarnessApp);
