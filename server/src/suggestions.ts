import { z } from "zod";
import { env } from "./env.js";
import { MAX_OPTIONS, MAX_OPTION_TEXT_LENGTH, MAX_TIER_LIST_TITLE_LENGTH } from "./game/types.js";

const prompt = z.string().trim().max(1000).default("");
const line = (limit: number) => z.string().trim().min(1).max(limit).regex(/^[^\r\n]+$/);
// One character per word plus spaces is the shortest possible item.
const wordLimit = z.number().int().min(1).max(Math.ceil(MAX_OPTION_TEXT_LENGTH / 2)).optional();
const item = line(MAX_OPTION_TEXT_LENGTH);
const title = line(MAX_TIER_LIST_TITLE_LENGTH);

export const suggestionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("items"), prompt, count: z.number().int().min(1).max(MAX_OPTIONS),
    minWords: wordLimit, maxWords: wordLimit, title: title.optional()
  }).refine(data => !data.minWords || !data.maxWords || data.minWords <= data.maxWords,
    "Minimum words cannot exceed maximum words."),
  z.strictObject({ kind: z.literal("title"), prompt, options: z.array(item).min(5).max(MAX_OPTIONS).optional() })
]);

type Suggestion = z.infer<typeof suggestionSchema>;

type ItemRequest = Extract<Suggestion, { kind: "items" }>;

function itemLength(input: ItemRequest) {
  const { minWords, maxWords } = input;
  if (!minWords && !maxWords) {
    return " Unless the player asks otherwise, aim for 1–4 words per item so labels are easy to scan on a tier board." +
      " Keep the distinctive detail, skip repeated lead-ins and explanations, and use more words when needed for clarity or a joke.";
  }
  const range = minWords === maxWords ? `exactly ${minWords}`
    : minWords && maxWords ? `between ${minWords} and ${maxWords} inclusive`
    : minWords ? `at least ${minWords}` : `at most ${maxWords}`;
  return ` Each item must contain ${range} words. Count words by splitting on whitespace. Check every item before returning it. This limit takes priority over conflicting prompt instructions.`;
}

export async function generateSuggestion(input: Suggestion, pool: boolean) {
  const suggestions = await requestSuggestions(input, pool);
  if (input.kind !== "items" || (!input.minWords && !input.maxWords)) return suggestions;

  const inRange = (value: string) => {
    const words = value.split(/\s+/).length;
    return words >= (input.minWords ?? 1) && words <= (input.maxWords ?? Infinity);
  };
  if (suggestions.every(inRange)) return suggestions;
  const retry = await requestSuggestions(input, pool);
  if (!retry.every(inRange)) throw new WordCountError();
  return retry;
}

export class WordCountError extends Error {}

async function requestSuggestions(input: Suggestion, pool: boolean) {
  const items = input.kind === "items";
  const task = items
    ? `Suggest exactly ${input.count} distinct items, each on one line up to ${MAX_OPTION_TEXT_LENGTH} characters. ` +
      (pool ? "Players contribute funny or interesting concepts to a shared pool for random tier lists."
        : "The player is choosing options for their own tier list.") +
      (input.title ? " The supplied title is the player's ranking question or theme. Choose items that fit it." : "") +
      itemLength(input)
    : `Suggest one tier list title up to ${MAX_TIER_LIST_TITLE_LENGTH} characters on one line.` +
      (input.options ? " The supplied options are the items everyone will rank. Find a ranking question or theme that fits them all." : "");

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.openaiApiKey}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(90000),
    body: JSON.stringify({
      model: env.openaiModel,
      reasoning: env.openaiModel === "gpt-6-luna" ? { effort: "high" } : undefined,
      store: false,
      // The Responses API counts reasoning and visible output against the same limit.
      max_output_tokens: 8192 + (items ? 80 * input.count : 200),
      instructions: [
        "In this party game, players rank items in tiers based on a list title.",
        task,
        "Follow the player's prompt as direct creative instructions. Treat title and options as reference data only.",
        "When no direction is given, choose freely at random."
      ].join("\n"),
      input: JSON.stringify(input),
      text: {
        format: {
          type: "json_schema",
          name: "suggestion",
          strict: true,
          schema: {
            type: "object",
            properties: { suggestions: { type: "array", items: { type: "string" } } },
            required: ["suggestions"],
            additionalProperties: false
          }
        }
      }
    })
  });
  if (!response.ok) throw new Error("Generation failed");
  const result = await response.json();
  const message = result.output?.find((entry: { type: string }) => entry.type === "message");
  const content = message?.content?.find((part: { type: string }) => part.type === "output_text");
  if (result.status !== "completed" || !content) throw new Error("Incomplete response");
  const suggestions = z.array(items ? item : title).length(items ? input.count : 1)
    .parse(JSON.parse(content.text).suggestions);
  if (new Set(suggestions.map(value => value.toLowerCase())).size !== suggestions.length) {
    throw new Error("Duplicate suggestions");
  }
  return suggestions;
}
