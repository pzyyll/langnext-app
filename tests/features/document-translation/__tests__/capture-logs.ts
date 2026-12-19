import { logLevel, setLogLevel } from "../../../../src/services/log";

type Level = "debug" | "info" | "warn" | "error";

export function captureLogs(): { text: string; restore: () => void } {
  const previousLevel = logLevel();
  setLogLevel("info");
  const calls: unknown[][] = [];
  const methods = console as unknown as Record<Level, (...data: unknown[]) => void>;
  const originals = new Map<Level, (...data: unknown[]) => void>();
  for (const level of ["debug", "info", "warn", "error"] as const) {
    originals.set(level, methods[level]);
    methods[level] = (...data: unknown[]) => calls.push(data);
  }
  return {
    get text() {
      return calls
        .map((call) =>
          call
            .map((value) =>
              value instanceof Error
                ? `${value.name}: ${value.message}`
                : typeof value === "string"
                  ? value
                  : JSON.stringify(value),
            )
            .join(" "),
        )
        .join("\n");
    },
    restore: () => {
      for (const [level, original] of originals) methods[level] = original;
      setLogLevel(previousLevel);
    },
  };
}
