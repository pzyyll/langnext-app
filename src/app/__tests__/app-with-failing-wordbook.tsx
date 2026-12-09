import { createTestWordbookDestination } from "../../features/wordbook/__tests__/test-destination";
import { registerCoreIntegrations } from "../integrations-setup";
import { startApp } from "../startup";

startApp({
  registerIntegrations: (registry) => {
    registerCoreIntegrations(registry);
    const destination = createTestWordbookDestination();
    registry.registerCapability({
      ...destination,
      bindingStore: {
        ...destination.bindingStore!,
        load: async () => {
          throw new Error("Destination loader failed");
        },
      },
    });
  },
});
