import geminiIcon from "../../../../../assets/icons/gemini.svg";
import { ConnectionFields } from "../../ui/connection-fields";
import type { ProviderPresentation } from "../../ui/contracts";

export const geminiPresentation: ProviderPresentation = {
  providerTypeId: "gemini",
  Settings: ConnectionFields,
  icon: geminiIcon,
  markStyle: "brand",
};
