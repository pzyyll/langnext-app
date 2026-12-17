import { registerCoreIntegrations } from "../../../src/app/integrations-setup";
import { startApp } from "../../../src/app/startup";
import { createTestWordbookDestination } from "../../features/wordbook/__tests__/test-destination";

// Every integration except Anki, plus one test wordbook destination: the
// Settings host must render the registered editor and never the Anki form.
startApp({
  registerIntegrations: (registry) => {
    registerCoreIntegrations(registry);
    registry.registerCapability(createTestWordbookDestination());
  },
});
