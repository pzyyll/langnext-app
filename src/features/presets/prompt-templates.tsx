import { cleanup, Text, View, type InputRef } from "nsh";
import { t } from "nsh/i18n";
import { isCompactPageLayout } from "../../components/layout/page-surface";
import { motion } from "../../components/motion";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, SectionHeading } from "../../components/ui/card";
import { Icon } from "../../components/ui/icon";
import { Input } from "../../components/ui/input";
import { Textarea } from "../../components/ui/textarea";
import { FormField } from "../../modules/ai/ui/form-field";
import type { PresetValidationField, PromptTemplate } from "./types";

export type TemplateEditableField = "templateName" | "systemTemplate" | "userTemplate";

interface PromptTemplatesProps {
  templates: readonly PromptTemplate[];
  defaultTemplateId: string;
  selectedTemplateId: string | null;
  saving: boolean;
  errorMessage: string | null;
  errorField: PresetValidationField | null;
  errorTemplateId: string | null;
  onSelectTemplate: (templateId: string) => void;
  onAddTemplate: () => void;
  onUpdateTemplate: (templateId: string, patch: Partial<PromptTemplate>) => void;
  onSetDefault: (templateId: string) => void;
  onRemoveTemplate: (templateId: string) => void;
  onTemplateFieldRef: (templateId: string, field: TemplateEditableField, node: InputRef) => void;
  onTemplateFieldFocus: (templateId: string, field: TemplateEditableField) => void;
  onClearTemplateRefs: (templateId: string) => void;
}

const TEMPLATE_VARIABLES = ["{{source_language}}", "{{target_language}}", "{{text}}"] as const;

export function PromptTemplates(props: PromptTemplatesProps) {
  const compact = isCompactPageLayout;

  const activeTemplate = (): PromptTemplate | null =>
    props.templates.find((tpl) => tpl.id === props.selectedTemplateId) ??
    props.templates[0] ??
    null;

  const selectedList = (): PromptTemplate[] => {
    const current = activeTemplate();
    return current ? [current] : [];
  };

  const templateFieldError = (templateId: string, field: TemplateEditableField): string | null => {
    if (props.errorField !== field) return null;
    if (props.errorTemplateId && props.errorTemplateId !== templateId) return null;
    return props.errorMessage;
  };

  const sectionError = () =>
    props.errorField === "templates" || props.errorField === "defaultTemplate"
      ? props.errorMessage
      : null;

  return (
    <Card class="gap-0 overflow-hidden p-0">
      <View
        class={`flex-row items-center justify-between gap-2 border-b border-border ${compact() ? "px-4 py-3" : "px-6 py-4"}`}
      >
        <SectionHeading title={t("presets.section.prompts")} />
        <Button
          testID="preset-add-template"
          variant="outline"
          size="sm"
          accessibilityLabel={t("presets.prompt.add")}
          disabled={props.saving}
          onPress={() => props.onAddTemplate()}
        >
          <Icon name="plus" tone="foreground" class="size-3.5" />
          <Text class="text-sm font-medium text-foreground">{t("presets.prompt.add")}</Text>
        </Button>
      </View>

      <If when={sectionError() !== null}>
        <View class={`border-b border-border ${compact() ? "px-4 py-2" : "px-6 py-2"}`}>
          <Text role="alert" class="text-xs text-destructive">
            {sectionError()}
          </Text>
        </View>
      </If>

      <View class={compact() ? "flex-col" : "flex-row"}>
        <View
          class={
            compact()
              ? "gap-1 border-b border-border bg-surface-rail p-3"
              : "w-52 shrink-0 gap-1 border-r border-border bg-surface-rail p-3"
          }
        >
          <Each of={props.templates} key={(tpl) => tpl.id}>
            {(tpl, index) => {
              const isSelected = () => activeTemplate()?.id === tpl().id;
              const isDefault = () => tpl().id === props.defaultTemplateId;
              const label = () =>
                tpl().name.trim() || t("presets.prompt.numberedName", { index: index() + 1 });
              return (
                <View
                  class={`rounded-xl border ${motion.navigationFeedback}`}
                  classList={{
                    "border-brand/40 bg-card shadow-control": isSelected(),
                    "border-transparent hover:bg-accent/70 active:bg-accent": !isSelected(),
                  }}
                >
                  <Button
                    testID={`preset-template-item-${index()}`}
                    variant="ghost"
                    size="row"
                    selected={isSelected()}
                    accessibilityLabel={label()}
                    onPress={() => props.onSelectTemplate(tpl().id)}
                    class="w-full min-w-0 flex-1 hover:bg-transparent active:bg-transparent selected:bg-transparent"
                  >
                    <View class="min-w-0 flex-1 flex-row items-center justify-between gap-2">
                      <Text
                        class={
                          isSelected()
                            ? "min-w-0 flex-1 truncate text-sm font-semibold text-foreground"
                            : "min-w-0 flex-1 truncate text-sm font-medium text-muted-foreground"
                        }
                      >
                        {label()}
                      </Text>
                      <If when={isDefault()}>
                        <Badge
                          testID="preset-template-default-badge"
                          tone="brand"
                          label={t("presets.prompt.defaultBadge")}
                        />
                      </If>
                    </View>
                  </Button>
                </View>
              );
            }}
          </Each>
        </View>

        <View class={compact() ? "gap-4 p-4" : "min-w-0 flex-1 gap-4 p-6"}>
          <Each of={selectedList()} key={(tpl) => tpl.id}>
            {(tpl) => {
              const templateId = tpl().id;
              cleanup(() => props.onClearTemplateRefs(templateId));
              const isDefault = () => tpl().id === props.defaultTemplateId;
              const canRemove = () => !props.saving && props.templates.length > 1 && !isDefault();
              const nameError = () => templateFieldError(tpl().id, "templateName");
              return (
                <View class="gap-4">
                  <View class="gap-1.5">
                    <View class="min-h-5 flex-row items-center">
                      <Text class="text-xs font-semibold text-muted-foreground">
                        {t("presets.prompt.nameLabel")}
                      </Text>
                    </View>
                    <View class="flex-row flex-wrap items-center gap-2">
                      <Input
                        testID="preset-template-name"
                        ref={(node) => props.onTemplateFieldRef(tpl().id, "templateName", node)}
                        value={tpl().name}
                        placeholder={t("presets.prompt.namePlaceholder")}
                        accessibilityLabel={t("presets.prompt.nameLabel")}
                        disabled={props.saving}
                        class="min-w-36 flex-1"
                        onFocus={() => props.onTemplateFieldFocus(tpl().id, "templateName")}
                        onChange={(name) => props.onUpdateTemplate(tpl().id, { name })}
                      />
                      <View class="shrink-0 flex-row items-center gap-2">
                        <Button
                          testID="preset-template-set-default"
                          variant="outline"
                          size="md"
                          label={t("presets.prompt.setDefault")}
                          disabled={props.saving || isDefault()}
                          onPress={() => props.onSetDefault(tpl().id)}
                        />
                        <Button
                          testID="preset-template-remove"
                          variant="destructive-outline"
                          size="md"
                          label={t("presets.prompt.remove")}
                          accessibilityLabel={t("presets.prompt.removeLabel", {
                            name: tpl().name.trim() || t("presets.prompt.defaultName"),
                          })}
                          disabled={!canRemove()}
                          onPress={() => props.onRemoveTemplate(tpl().id)}
                        />
                      </View>
                    </View>
                    <If when={Boolean(nameError())}>
                      <Text role="alert" class="text-xs text-destructive">
                        {nameError()}
                      </Text>
                    </If>
                  </View>

                  <FormField
                    label={t("presets.prompt.systemLabel")}
                    error={templateFieldError(tpl().id, "systemTemplate")}
                  >
                    <Textarea
                      testID="preset-template-system"
                      ref={(node) => props.onTemplateFieldRef(tpl().id, "systemTemplate", node)}
                      value={tpl().systemTemplate}
                      accessibilityLabel={t("presets.prompt.systemLabel")}
                      disabled={props.saving}
                      onFocus={() => props.onTemplateFieldFocus(tpl().id, "systemTemplate")}
                      onChange={(systemTemplate) =>
                        props.onUpdateTemplate(tpl().id, { systemTemplate })
                      }
                    />
                  </FormField>

                  <View class="gap-2">
                    <FormField
                      label={t("presets.prompt.userLabel")}
                      error={templateFieldError(tpl().id, "userTemplate")}
                    >
                      <Textarea
                        testID="preset-template-user"
                        ref={(node) => props.onTemplateFieldRef(tpl().id, "userTemplate", node)}
                        value={tpl().userTemplate}
                        accessibilityLabel={t("presets.prompt.userLabel")}
                        disabled={props.saving}
                        onFocus={() => props.onTemplateFieldFocus(tpl().id, "userTemplate")}
                        onChange={(userTemplate) =>
                          props.onUpdateTemplate(tpl().id, { userTemplate })
                        }
                      />
                    </FormField>

                    <View class="flex-row flex-wrap items-center gap-1.5">
                      <Text class="text-xs text-muted-foreground">
                        {t("presets.prompt.variablesLabel")}
                      </Text>
                      <Each of={TEMPLATE_VARIABLES} key={(item) => item}>
                        {(variable) => <Badge label={variable()} tone="brand" mono />}
                      </Each>
                    </View>
                  </View>
                </View>
              );
            }}
          </Each>
        </View>
      </View>
    </Card>
  );
}
