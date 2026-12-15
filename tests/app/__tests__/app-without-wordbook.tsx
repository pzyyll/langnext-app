import { registerCoreIntegrations } from "../../../src/app/integrations-setup";
import { startApp } from "../../../src/app/startup";

// The production startup path with every integration except the wordbook
// destinations: a test opens this entry to prove a build without them never
// reads their records and never shows their collection actions.
startApp({ registerIntegrations: registerCoreIntegrations });
