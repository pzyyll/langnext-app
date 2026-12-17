import opencodeIcon from "../../../../../assets/icons/opencode.svg";
import { ConnectionFields } from "../../ui/connection-fields";
import type { ProviderPresentation } from "../../ui/contracts";

export const opencodeGoPresentation: ProviderPresentation = {
  providerTypeId: "opencode-go",
  Settings: ConnectionFields,
  icon: opencodeIcon,
  markStyle: "brand",
};
