import { anthropicPresentation } from "../../modules/ai/providers/anthropic/presentation";
import { anthropicProvider } from "../../modules/ai/providers/anthropic/definition";
import { customPresentation } from "../../modules/ai/providers/custom/presentation";
import { customProvider } from "../../modules/ai/providers/custom/definition";
import { deepseekPresentation } from "../../modules/ai/providers/deepseek/presentation";
import { deepseekProvider } from "../../modules/ai/providers/deepseek/definition";
import { geminiPresentation } from "../../modules/ai/providers/gemini/presentation";
import { geminiProvider } from "../../modules/ai/providers/gemini/definition";
import { openaiPresentation } from "../../modules/ai/providers/openai/presentation";
import { openaiProvider } from "../../modules/ai/providers/openai/definition";
import { opencodeGoPresentation } from "../../modules/ai/providers/opencode-go/presentation";
import { opencodeGoProvider } from "../../modules/ai/providers/opencode-go/definition";
import type { IntegrationRegistry } from "../../framework/integrations";

export function registerAiIntegrations(registry: IntegrationRegistry): void {
  registry.registerProvider(openaiProvider);
  registry.registerProvider(geminiProvider);
  registry.registerProvider(anthropicProvider);
  registry.registerProvider(deepseekProvider);
  registry.registerProvider(opencodeGoProvider);
  registry.registerProvider(customProvider);

  registry.registerPresentation(openaiPresentation);
  registry.registerPresentation(geminiPresentation);
  registry.registerPresentation(anthropicPresentation);
  registry.registerPresentation(deepseekPresentation);
  registry.registerPresentation(opencodeGoPresentation);
  registry.registerPresentation(customPresentation);
}
