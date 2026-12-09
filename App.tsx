import { builtinFeatureModules } from "./src/app/builtin-features";
import { startApp } from "./src/app/startup";

// The entry supplies the build's feature modules; tests replace only this input.
startApp(builtinFeatureModules);
