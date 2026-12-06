import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Operator configuration fails fast: a malformed value stops the config module
 * from loading at all, so the server never serves with a bad schedule.
 */
describe("config validates BACKUP_CRON at startup", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.resetModules();
	});

	// @spec RESILIENCE-BACKUP-003, PLATFORM-CONFIG-001
	it("refuses to load when BACKUP_CRON is not a cron expression", async () => {
		vi.resetModules();
		vi.stubEnv("BACKUP_CRON", "every night at three");
		await expect(import("@/lib/config")).rejects.toThrow(/BACKUP_CRON/);
	});

	// @spec RESILIENCE-BACKUP-002
	it("accepts a valid five-field expression", async () => {
		vi.resetModules();
		vi.stubEnv("BACKUP_CRON", "*/15 * * * *");
		const { config } = await import("@/lib/config");
		expect(config.backup.cron).toBe("*/15 * * * *");
	});
});

/**
 * The AI provider is configured with provider-neutral LLM_* variables. The
 * OPENROUTER_* names they replaced are still read, one variable at a time,
 * when the LLM_* one is unset or blank.
 */
describe("config resolves the AI provider variables", () => {
	const AI_VARS = [
		"LLM_API_KEY",
		"LLM_MODEL",
		"LLM_BASE_URL",
		"OPENROUTER_API_KEY",
		"OPENROUTER_MODEL",
		"OPENROUTER_BASE_URL",
	];

	async function loadAi(env: Record<string, string>) {
		vi.resetModules();
		for (const name of AI_VARS) vi.stubEnv(name, env[name] ?? "");
		const { config } = await import("@/lib/config");
		return config.ai;
	}

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.resetModules();
	});

	// @spec PLATFORM-CONFIG-008
	it("reads the key, model, and base URL from the LLM_* variables", async () => {
		const ai = await loadAi({
			LLM_API_KEY: "key-new",
			LLM_MODEL: "vendor/model-new",
			LLM_BASE_URL: "https://gateway.example/v1",
		});
		expect(ai.apiKey).toBe("key-new");
		expect(ai.model).toBe("vendor/model-new");
		expect(ai.baseUrl).toBe("https://gateway.example/v1");
	});

	// @spec PLATFORM-CONFIG-008
	it("falls back to the OPENROUTER_* names when the LLM_* ones are unset", async () => {
		const ai = await loadAi({
			OPENROUTER_API_KEY: "key-legacy",
			OPENROUTER_MODEL: "vendor/model-legacy",
			OPENROUTER_BASE_URL: "https://legacy.example/v1",
		});
		expect(ai.apiKey).toBe("key-legacy");
		expect(ai.model).toBe("vendor/model-legacy");
		expect(ai.baseUrl).toBe("https://legacy.example/v1");
	});

	// @spec PLATFORM-CONFIG-008
	it("prefers LLM_* when both names are set", async () => {
		const ai = await loadAi({
			LLM_API_KEY: "key-new",
			OPENROUTER_API_KEY: "key-legacy",
			LLM_MODEL: "vendor/model-new",
			OPENROUTER_MODEL: "vendor/model-legacy",
			LLM_BASE_URL: "https://gateway.example/v1",
			OPENROUTER_BASE_URL: "https://legacy.example/v1",
		});
		expect(ai.apiKey).toBe("key-new");
		expect(ai.model).toBe("vendor/model-new");
		expect(ai.baseUrl).toBe("https://gateway.example/v1");
	});

	// @spec PLATFORM-CONFIG-008
	it("resolves each variable independently and treats a blank value as unset", async () => {
		const ai = await loadAi({
			LLM_API_KEY: "key-new",
			LLM_MODEL: "   ",
			OPENROUTER_MODEL: "vendor/model-legacy",
			OPENROUTER_API_KEY: "key-legacy",
		});
		expect(ai.apiKey).toBe("key-new");
		expect(ai.model).toBe("vendor/model-legacy");
	});

	// @spec PLATFORM-CONFIG-004
	it("defaults the model and base URL when neither name supplies one", async () => {
		const ai = await loadAi({ LLM_API_KEY: "key-new" });
		expect(ai.model).toBe("openai/gpt-4o");
		expect(ai.baseUrl).toBe("https://openrouter.ai/api/v1");
	});

	// @spec PLATFORM-CONFIG-003
	it("enables AI from either key name and disables it with neither", async () => {
		expect((await loadAi({})).enabled).toBe(false);
		expect((await loadAi({ LLM_API_KEY: "key-new" })).enabled).toBe(true);
		expect((await loadAi({ OPENROUTER_API_KEY: "key-legacy" })).enabled).toBe(
			true,
		);
	});
});
