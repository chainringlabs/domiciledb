import path from "node:path";
import cron from "node-cron";
import { z } from "zod";

/**
 * The single place environment is read. Everything here is OPERATOR config set
 * at deploy/runtime — never an end-user setting (see feature-spec §3, §7, §9).
 *
 * Import `config` from here; never read `process.env` elsewhere.
 */

const envSchema = z.object({
	NODE_ENV: z
		.enum(["development", "test", "production"])
		.default("development"),

	// Where the SQLite db, media, and backups live. Defaults to ./data locally;
	// the container sets DATA_DIR=/data explicitly.
	DATA_DIR: z.string().min(1).optional(),

	// AI Assist: any OpenAI-compatible chat-completions endpoint. Blank key
	// disables AI features; model and base URL fall back to DEFAULT_AI_* below.
	LLM_API_KEY: z.string().optional().default(""),
	LLM_MODEL: z.string().optional().default(""),
	LLM_BASE_URL: z.string().optional().default(""),
	// Legacy names for the three above, read only where the LLM_* one is blank.
	OPENROUTER_API_KEY: z.string().optional().default(""),
	OPENROUTER_MODEL: z.string().optional().default(""),
	OPENROUTER_BASE_URL: z.string().optional().default(""),
	// Site URL sent as HTTP-Referer so OpenRouter attributes usage to this app.
	OPENROUTER_REFERER: z.string().optional().default(""),
	// Ceiling on paid AI calls per hour across the whole process (spend guard).
	AI_MAX_CALLS_PER_HOUR: z.coerce.number().int().min(0).default(60),
	// Test-only: return canned AI responses instead of calling the provider.
	AI_FAKE: z
		.enum(["0", "1"])
		.optional()
		.default("0")
		.transform((v) => v === "1"),

	// Off-site backup. Blank bucket disables scheduled backups.
	S3_ENDPOINT: z.string().optional().default(""),
	S3_REGION: z.string().min(1).default("us-east-1"),
	S3_BUCKET: z.string().optional().default(""),
	S3_ACCESS_KEY_ID: z.string().optional().default(""),
	S3_SECRET_ACCESS_KEY: z.string().optional().default(""),
	// A typo here must stop startup, not silently skip every scheduled backup.
	// @spec RESILIENCE-BACKUP-003
	BACKUP_CRON: z
		.string()
		.min(1)
		.default("0 3 * * *")
		.refine((v) => cron.validate(v), {
			message: "BACKUP_CRON must be a valid cron expression (e.g. 0 3 * * *)",
		}),

	// Upload + media-storage ceilings (no auth in front of the capture forms).
	UPLOAD_MAX_FILE_MB: z.coerce.number().positive().default(25),
	UPLOAD_MAX_FILES_PER_REQUEST: z.coerce.number().int().positive().default(20),
	MEDIA_MAX_TOTAL_MB: z.coerce.number().min(0).default(20480),
	// Largest single file /api/media will serve.
	MEDIA_MAX_SERVE_MB: z.coerce.number().positive().default(100),

	// Minimum seconds between full /api/export runs (a VACUUM + whole-tree zip).
	EXPORT_MIN_INTERVAL_SECONDS: z.coerce.number().int().min(0).default(60),
	// Most items one proof-packet PDF will render before the request is refused.
	PROOF_PACKET_MAX_ITEMS: z.coerce.number().int().positive().default(2000),
	// Ceiling on distinct categories (free-form AI suggestions create these).
	MAX_CATEGORIES: z.coerce.number().int().positive().default(500),

	// Coverage + valuation tuning.
	// @spec COVERAGE-CALC-008
	COVERAGE_WARN_PCT: z.coerce.number().gt(0).lte(1).default(0.8),
	// @spec CURRENT-REMIND-005
	REVALUATION_CADENCE_DAYS: z.coerce.number().int().positive().default(90),
});

const parsed = envSchema.parse(process.env);

const DEFAULT_AI_MODEL = "openai/gpt-4o";
const DEFAULT_AI_BASE_URL = "https://openrouter.ai/api/v1";

/** The first value that is not blank, or "" when every one is. */
function firstSet(...values: string[]): string {
	return values.find((v) => v.trim().length > 0) ?? "";
}

// Each AI variable resolves on its own: LLM_* first, then its legacy name.
// @spec PLATFORM-CONFIG-008
const aiApiKey = firstSet(parsed.LLM_API_KEY, parsed.OPENROUTER_API_KEY);
const aiModel =
	firstSet(parsed.LLM_MODEL, parsed.OPENROUTER_MODEL) || DEFAULT_AI_MODEL;
const aiBaseUrl =
	firstSet(parsed.LLM_BASE_URL, parsed.OPENROUTER_BASE_URL) ||
	DEFAULT_AI_BASE_URL;

const dataDir = parsed.DATA_DIR
	? path.resolve(parsed.DATA_DIR)
	: path.join(process.cwd(), "data");

// @spec PLATFORM-CONFIG-001, PLATFORM-CONFIG-002, PLATFORM-CONFIG-003, PLATFORM-CONFIG-004, PLATFORM-CONFIG-005, PLATFORM-CONFIG-007
export const config = {
	nodeEnv: parsed.NODE_ENV,
	isProd: parsed.NODE_ENV === "production",

	/** Resolved absolute paths under the data volume. */
	paths: {
		dataDir,
		dbFile: path.join(dataDir, "domiciledb.db"),
		backupDir: path.join(dataDir, "backup"),
		backupSnapshot: path.join(dataDir, "backup", "domiciledb-snapshot.db"),
		latestPdf: path.join(dataDir, "backup", "proof-packet-latest.pdf"),
		backupStatus: path.join(dataDir, "backup", "status.json"),
		mediaDir: path.join(dataDir, "media"),
	},

	ai: {
		apiKey: aiApiKey,
		model: aiModel,
		baseUrl: aiBaseUrl,
		referer: parsed.OPENROUTER_REFERER,
		/** App name reported to OpenRouter (X-OpenRouter-Title) for attribution. */
		title: "DomicileDB",
		fake: parsed.AI_FAKE,
		/** Paid calls allowed per rolling hour; extra calls are refused unsent. */
		maxCallsPerHour: parsed.AI_MAX_CALLS_PER_HOUR,
		get enabled() {
			return aiApiKey.length > 0;
		},
	},

	backup: {
		endpoint: parsed.S3_ENDPOINT,
		region: parsed.S3_REGION,
		bucket: parsed.S3_BUCKET,
		accessKeyId: parsed.S3_ACCESS_KEY_ID,
		secretAccessKey: parsed.S3_SECRET_ACCESS_KEY,
		cron: parsed.BACKUP_CRON,
		get enabled() {
			return parsed.S3_BUCKET.length > 0;
		},
	},

	uploads: {
		/** Largest single accepted upload. */
		maxFileBytes: Math.floor(parsed.UPLOAD_MAX_FILE_MB * 1024 * 1024),
		/** Most files honoured from one multipart request. */
		maxFilesPerRequest: parsed.UPLOAD_MAX_FILES_PER_REQUEST,
		/** Ceiling on total bytes stored under DATA_DIR/media. */
		maxMediaTotalBytes: Math.floor(parsed.MEDIA_MAX_TOTAL_MB * 1024 * 1024),
		/** Largest single file the media route will serve. */
		maxServeBytes: Math.floor(parsed.MEDIA_MAX_SERVE_MB * 1024 * 1024),
	},

	export: {
		/** Minimum gap between full exports; extra requests get 429 (no auth here). */
		minIntervalMs: parsed.EXPORT_MIN_INTERVAL_SECONDS * 1000,
		/** Item ceiling for one rendered proof packet; bigger asks must filter. */
		maxPacketItems: parsed.PROOF_PACKET_MAX_ITEMS,
	},

	categories: {
		/** Most distinct categories that may exist; past this, none are created. */
		max: parsed.MAX_CATEGORIES,
	},

	coverage: {
		/** Fraction of Coverage B at which the "approaching limit" nudge fires. */
		warnPct: parsed.COVERAGE_WARN_PCT,
	},

	valuation: {
		/** Days after which a replacement-cost value is considered stale. */
		revaluationCadenceDays: parsed.REVALUATION_CADENCE_DAYS,
	},
} as const;

export type AppConfig = typeof config;
