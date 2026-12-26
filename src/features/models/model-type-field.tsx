import { t } from "nsh/i18n";
import { Select } from "../../components/ui/select";
import type { ProviderModel } from "../../modules/ai/contracts/model";
import { FormField } from "../../modules/ai/ui/form-field";
import { inferModelType, modelTypeItems } from "./model-helpers";

export function ModelTypeField(props: {
  testID: string;
  modelKey: string;
  value: ProviderModel["modelType"];
  onChange: (value: NonNullable<ProviderModel["modelType"]>) => void;
}) {
  return (
    <FormField label={t("models.model.type")}>
      <Select
        testID={props.testID}
        accessibilityLabel={t("models.model.type")}
        items={modelTypeItems()}
        value={props.value ?? inferModelType(props.modelKey)}
        onChange={(v) => {
          if (v === "generation" || v === "embedding") props.onChange(v);
        }}
      />
    </FormField>
  );
}
