import cubeIcon from "../../../../../assets/icons/cube-outline.svg";
import { ConnectionFields } from "../../ui/connection-fields";
import type { ProviderPresentation } from "../../ui/contracts";

export const customPresentation: ProviderPresentation = {
  providerTypeId: "custom",
  Settings: ConnectionFields,
  icon: cubeIcon,
};
