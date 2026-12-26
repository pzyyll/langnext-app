import { SentenceAlignmentNative, type SentenceAlignmentPair } from "langnext-native";
import { embedTexts, isE5, type EmbeddingChoice } from "../models/embeddings";

export async function alignSentences(
  choice: EmbeddingChoice | null,
  source: string,
  blocks: (string | null)[],
  signal: AbortSignal,
): Promise<SentenceAlignmentPair[] | null> {
  if (signal.aborted || !source.trim() || !blocks.some((block) => block?.trim())) return [];
  if (!choice) return SentenceAlignmentNative.alignSemantic(source, blocks);
  const texts = SentenceAlignmentNative.embeddingInputs(source, blocks);
  if (!texts.length) return [];
  const embeddings = await embedTexts(choice, texts, signal);
  if (signal.aborted) return [];
  return SentenceAlignmentNative.alignEmbeddings(source, blocks, embeddings, isE5(choice));
}
