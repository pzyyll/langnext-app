import anthropicIcon from "../../../../../assets/icons/anthropic.svg";
import { ConnectionFields } from "../../ui/connection-fields";
import type { ProviderPresentation } from "../../ui/contracts";

export const anthropicPresentation: ProviderPresentation = {
  providerTypeId: "anthropic",
  Settings: ConnectionFields,
  icon: anthropicIcon,
};
