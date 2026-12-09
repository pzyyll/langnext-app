import { wordbookFeatureModule } from "../features/wordbook/module";
import type { FeatureModule } from "./feature-modules";

/**
 * The modules this build ships, in Settings order. A module left out of this
 * list gets no startup work, no settings section, and no Quick Translate action.
 */
export const builtinFeatureModules: readonly FeatureModule[] = [wordbookFeatureModule];
