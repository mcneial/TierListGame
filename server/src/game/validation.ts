import { z } from "zod";
import {
  DEFAULT_TIERS,
  MAX_OPTION_TEXT_LENGTH,
  MAX_OPTIONS,
  MAX_ROOM_PLAYERS,
  MAX_TIER_LIST_TITLE_LENGTH,
  MAX_TIER_NAME_LENGTH,
  MAX_TIERS,
  MAX_USERNAME_LENGTH,
  MIN_OPTIONS,
  MIN_ROOM_PLAYERS,
  MIN_TIERS
} from "./types.js";

const trimmedString = (maxLength: number, label: string) =>
  z
    .string()
    .trim()
    .min(1, `${label} is required.`)
    .max(maxLength, `${label} must be ${maxLength} characters or fewer.`);

export const hostAuthorizationSchema = z.object({
  password: z.string().min(1, "Password is required.")
});

export const predictionSchema = z.object({
  promptId: z.string().uuid(),
  tier: z.number().int().nonnegative()
});

export const timerActionSchema = z.object({
  phaseId: z.string().uuid(),
  action: z.enum(["extend", "end"])
});

const timerSeconds = z.number().int().min(0).max(3600);

export const conceptsSchema = z.object({
  phaseId: z.string().uuid(),
  temporaryTitle: z.string().optional(),
  concepts: z.array(trimmedString(MAX_OPTION_TEXT_LENGTH, "Concept")).max(MAX_OPTIONS)
});

export const temporaryTitleSchema = z.string().trim()
  .min(1, "Add a temporary title for the ranker.")
  .max(MAX_TIER_LIST_TITLE_LENGTH, "Keep the temporary title to 80 characters or fewer.");

export const telephoneSchema = z.object({
  phaseId: z.string().uuid(),
  submit: z.boolean(),
  draft: z.union([
    z.object({ placements: z.array(z.number().int().min(0).max(DEFAULT_TIERS.length - 1).nullable()).max(MAX_OPTIONS) }).strict(),
    z.object({ title: z.string().trim().max(MAX_TIER_LIST_TITLE_LENGTH) }).strict()
  ])
});

export type TelephoneInput = z.infer<typeof telephoneSchema>;

const fightPhase = z.string().uuid();
export const titleFightSchema = z.discriminatedUnion("action", [
  z.object({ phaseId: fightPhase, action: z.literal("draft"), title: z.string().max(MAX_TIER_LIST_TITLE_LENGTH) }),
  z.object({ phaseId: fightPhase, action: z.literal("bluff"), title: trimmedString(MAX_TIER_LIST_TITLE_LENGTH, "Title") }),
  z.object({ phaseId: fightPhase, action: z.literal("vote"), choiceId: z.string().uuid() })
]);

export type TitleFightInput = z.infer<typeof titleFightSchema>;

const roleChoice = z.union([z.string().uuid(), z.literal("random")]).nullable();

export const answerKeyRolesSchema = z.object({
  judgeId: roleChoice,
  creatorId: roleChoice
});

export const quickCreatorsSchema = z.object({
  creatorIds: z.array(z.string().uuid()).max(MAX_ROOM_PLAYERS)
});

export const roomSettingsSchema = z.object({
  maxLists: z.number().int().min(1).max(MAX_ROOM_PLAYERS).optional(),
  gameMode: z.enum(["classic", "quickClassic", "chaos", "telephone", "answerKey", "titleFight"]),
  authoringSeconds: timerSeconds,
  secondsPerList: timerSeconds,
  predictionsPerList: z.number().int().min(0).max(5),
  maxPlayers: z
    .number()
    .int()
    .min(MIN_ROOM_PLAYERS, `Player count must be at least ${MIN_ROOM_PLAYERS}.`)
    .max(MAX_ROOM_PLAYERS, `Player count must be ${MAX_ROOM_PLAYERS} or fewer.`)
});

export type RoomSettings = z.infer<typeof roomSettingsSchema>;

export const createRoomSchema = roomSettingsSchema.extend({
  username: trimmedString(MAX_USERNAME_LENGTH, "Username"),
  gameMode: roomSettingsSchema.shape.gameMode.default("classic"),
  authoringSeconds: timerSeconds.default(0),
  secondsPerList: timerSeconds.default(0),
  predictionsPerList: roomSettingsSchema.shape.predictionsPerList.default(1)
});

export const joinRoomSchema = z.object({
  username: trimmedString(MAX_USERNAME_LENGTH, "Username")
});

export const tierListSchema = z
  .object({
    title: trimmedString(MAX_TIER_LIST_TITLE_LENGTH, "Tier list title"),
    tiers: z.array(trimmedString(MAX_TIER_NAME_LENGTH, "Tier name"))
      .min(MIN_TIERS, `Name at least ${MIN_TIERS} tiers.`)
      .max(MAX_TIERS, `Use no more than ${MAX_TIERS} tiers.`),
    options: z
      .array(trimmedString(MAX_OPTION_TEXT_LENGTH, "Option"))
      .min(MIN_OPTIONS, `You need at least ${MIN_OPTIONS} options.`)
      .max(MAX_OPTIONS, `Use no more than ${MAX_OPTIONS} options.`),
    placements: z.array(z.number().int().min(0, "Choose a valid tier for each option.")
      .max(MAX_TIERS - 1, "Choose a valid tier for each option.").nullable())
  })
  .superRefine((value, ctx) => {
    if (value.placements.length !== value.options.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Placements must line up with the option list.",
        path: ["placements"]
      });
    }

    if (new Set(value.tiers.map((tier) => tier.toLowerCase())).size !== value.tiers.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Tier names must be unique.",
        path: ["tiers"]
      });
    }
  });

export const tierListDraftSchema = z
  .object({
    title: z.string().trim().max(MAX_TIER_LIST_TITLE_LENGTH),
    tiers: z.array(z.string().trim().max(MAX_TIER_NAME_LENGTH)).min(MIN_TIERS).max(MAX_TIERS),
    options: z.array(z.string().trim().max(MAX_OPTION_TEXT_LENGTH)).max(MAX_OPTIONS),
    placements: z.array(z.number().int().min(0).max(MAX_TIERS - 1).nullable())
  })
  .superRefine((value, ctx) => {
    if (value.placements.length !== value.options.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Placements must line up with the option list.",
        path: ["placements"]
      });
    }
  });

export const answerSchema = z.object({
  placements: z.array(z.number().int().min(0).max(MAX_TIERS - 1).nullable()),
  starRating: z.number().int().min(1).max(5).nullable()
});

export const reviewAnswerSchema = answerSchema.extend({ reviewId: z.string().uuid() });

export function createInitialDraft() {
  const options = Array<string>(MIN_OPTIONS).fill("");
  return {
    title: "",
    tiers: [...DEFAULT_TIERS],
    options,
    placements: options.map(() => null),
    submitted: false,
    updatedAt: Date.now()
  };
}
