import { cleanup, Overlay, signal, Text, View } from "nsh";
import { Toast as BaseToast, ToastManager, ToastStack, type ToastEntry } from "nsh/base";
import { t } from "nsh/i18n";
import { motion } from "../motion";
import { Button } from "./button";
import { Icon, type IconName } from "./icon";

export type ToastTone = "info" | "success" | "destructive" | "warning";

interface ToastPayload {
  id: string;
  title: string;
  description?: string;
  tone: ToastTone;
}

const manager = new ToastManager(motion.toastStack);
const entries = signal<ToastEntry[]>([]);
const paused = signal(false);
let nextSeq = 0;
let timer: ReturnType<typeof setInterval> | null = null;

function syncEntries() {
  entries.set(manager.visible(3));
}

function stopTicker() {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

function ensureTicker() {
  if (timer !== null) return;
  timer = setInterval(() => {
    const adv = manager.advance(paused());
    if (adv.changed || adv.removed.length > 0) {
      syncEntries();
    }
    if (manager.isEmpty()) {
      stopTicker();
    }
  }, 80);
}

function pushToast(tone: ToastTone, title: string, description?: string, timeoutMs = 3500): string {
  nextSeq += 1;
  const id = `toast-${nextSeq}`;
  const payload: ToastPayload = { id, title, description, tone };
  manager.push(id, payload, { timeout: timeoutMs });
  syncEntries();
  ensureTicker();
  return id;
}

/** App-wide non-intrusive toast notifications. */
export const toast = {
  info(title: string, description?: string) {
    return pushToast("info", title, description);
  },
  success(title: string, description?: string) {
    return pushToast("success", title, description);
  },
  warning(title: string, description?: string) {
    return pushToast("warning", title, description, 4500);
  },
  error(title: string, description?: string) {
    return pushToast("destructive", title, description, 5000);
  },
  dismiss(id: string) {
    if (manager.dismiss(id)) {
      syncEntries();
      ensureTicker();
    }
  },
};

const TOAST_STYLES = {
  info: { icon: "mdi:information", surface: "border-info/80 bg-info/14" },
  success: { icon: "mdi:check", surface: "border-success/80 bg-success/14" },
  warning: { icon: "mdi:alert", surface: "border-warning/80 bg-warning/14" },
  destructive: { icon: "mdi:alert-circle", surface: "border-destructive/80 bg-destructive/14" },
} satisfies Record<ToastTone, { icon: IconName; surface: string }>;

/** Mounts inside the app root so any screen can trigger transient toasts. */
export function ToastViewport() {
  cleanup(() => {
    stopTicker();
    manager.dismissAll();
    entries.set([]);
  });

  return (
    <If when={entries().length > 0}>
      <Overlay class="inset-x-0 bottom-4 items-center pointer-events-none">
        <ToastStack
          testID="toast-stack"
          placement="bottomCenter"
          motion={motion.toastStack}
          class="w-80 max-w-full pointer-events-none"
          onExpandedChange={({ expanded }) => paused.set(expanded)}
          onCancel={() => {
            manager.dismissAll();
            syncEntries();
          }}
        >
          <Each of={entries()} key={(entry) => entry.id}>
            {(entry) => {
              const payload = () => entry().value as ToastPayload;
              const style = () => TOAST_STYLES[payload().tone];
              return (
                <BaseToast
                  testID={`toast-${payload().tone}`}
                  transitionStatus={entry().status}
                  accessibilityLabel={payload().title}
                  class={`rounded-lg bg-popover pointer-events-none ${motion.toastTransition}`}
                  startingClass={motion.toastHidden}
                  endingClass={motion.toastHidden}
                  onDismissRequest={() => toast.dismiss(entry().id)}
                >
                  {/* Keep the tint over an opaque surface when notifications overlap. */}
                  <View
                    class={`min-h-14 flex-row items-center gap-3 rounded-lg border py-3 pl-4 pr-2.5 ${style().surface}`}
                  >
                    <Icon
                      name={style().icon}
                      tone={`${payload().tone}-ink`}
                      class="size-5.5 shrink-0"
                    />
                    <View class="min-w-0 flex-1 gap-0.5">
                      <Text class="text-sm font-medium text-popover-foreground">
                        {payload().title}
                      </Text>
                      <If when={payload().description !== undefined}>
                        <Text class="text-xs text-muted-foreground">{payload().description}</Text>
                      </If>
                    </View>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      accessibilityLabel={t("common.dismiss")}
                      onPress={() => toast.dismiss(entry().id)}
                      class="shrink-0 pointer-events-auto"
                    >
                      <Icon name="mdi:close" tone="muted-foreground" class="size-4.5" />
                    </Button>
                  </View>
                </BaseToast>
              );
            }}
          </Each>
        </ToastStack>
      </Overlay>
    </If>
  );
}
