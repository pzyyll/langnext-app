import { SentenceAlignmentNative, type SentenceAlignmentPair } from "langnext-native";
import { embedTexts, isE5, type EmbeddingChoice } from "../models/embeddings";

export interface AlignSentencesNative {
  alignSemantic: (
    sourceText: string,
    targetBlocks: (string | null)[],
  ) => Promise<SentenceAlignmentPair[] | null>;
  cancelSemantic?: () => void;
  embeddingInputs: (sourceText: string, targetBlocks: (string | null)[]) => string[];
  alignEmbeddings: (
    sourceText: string,
    targetBlocks: (string | null)[],
    embeddings: number[][],
    e5: boolean,
  ) => Promise<SentenceAlignmentPair[]>;
  refinementInputs?: (
    sourceText: string,
    targetBlocks: (string | null)[],
    baseEmbeddings: number[][],
    e5: boolean,
  ) => Promise<string[]>;
  alignRefinedEmbeddings?: (
    sourceText: string,
    targetBlocks: (string | null)[],
    baseEmbeddings: number[][],
    refinementEmbeddings: number[][],
    e5: boolean,
  ) => Promise<SentenceAlignmentPair[]>;
}

export interface AlignSentencesDeps {
  native?: AlignSentencesNative;
  embedTexts?: (
    choice: EmbeddingChoice,
    texts: string[],
    signal: AbortSignal,
  ) => Promise<number[][]>;
  isE5?: (choice: EmbeddingChoice) => boolean;
}

export async function alignSentences(
  choice: EmbeddingChoice | null,
  source: string,
  blocks: (string | null)[],
  signal: AbortSignal,
  deps: AlignSentencesDeps = {},
): Promise<SentenceAlignmentPair[] | null> {
  if (signal.aborted || !source.trim() || !blocks.some((block) => block?.trim())) return [];
  const native = deps.native ?? SentenceAlignmentNative;
  if (!choice) {
    const onAbort = () => {
      native.cancelSemantic?.();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await native.alignSemantic(source, blocks);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }
  const texts = native.embeddingInputs(source, blocks);
  if (!texts.length) return [];
  const runEmbed = deps.embedTexts ?? embedTexts;
  const checkE5 = deps.isE5 ?? isE5;
  const e5 = checkE5(choice);
  const baseEmbeddings = await runEmbed(choice, texts, signal);
  if (signal.aborted) return [];
  if (
    typeof native.refinementInputs === "function" &&
    typeof native.alignRefinedEmbeddings === "function"
  ) {
    const extraTexts = await native.refinementInputs(source, blocks, baseEmbeddings, e5);
    if (signal.aborted) return [];
    if (extraTexts.length > 0) {
      const refinementEmbeddings = await runEmbed(choice, extraTexts, signal);
      if (signal.aborted) return [];
      return native.alignRefinedEmbeddings(
        source,
        blocks,
        baseEmbeddings,
        refinementEmbeddings,
        e5,
      );
    }
  }
  return native.alignEmbeddings(source, blocks, baseEmbeddings, e5);
}
