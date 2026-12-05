import { type Component, visibleWidth } from "@nycode/tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import snakeExtension from "../../../examples/extensions/games/snake.ts";
import spaceInvadersExtension from "../../../examples/extensions/games/space-invaders.ts";
import ticTacToeExtension from "../../../examples/extensions/games/tic-tac-toe/index.ts";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
	ExtensionToolContext,
	RegisteredCommand,
	ToolDefinition,
} from "../../../src/core/extensions/types.ts";

interface DisposableComponent extends Component {
	handleInput?(data: string): void;
	dispose?(): void;
}

describe("example game extensions low findings", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	describe("tic-tac-toe state reconstruction (S02B0-002)", () => {
		function setupTicTacToe() {
			const tools = new Map<string, ToolDefinition>();
			const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => Promise<void>>();
			const api = {
				on(event: string, handler: (event: unknown, ctx: ExtensionContext) => Promise<void>) {
					handlers.set(event, handler);
				},
				registerTool(def: ToolDefinition) {
					tools.set(def.name, def);
				},
				registerCommand() {},
				registerMessageRenderer() {},
				appendEntry() {},
				sendMessage() {},
				setSessionName() {},
			} as unknown as ExtensionAPI;

			ticTacToeExtension(api);
			const seeBoard = tools.get("tic_tac_toe_see_board");
			const onSessionStart = handlers.get("session_start");
			if (!seeBoard || !onSessionStart) {
				throw new Error("tic-tac-toe extension did not register expected handlers/tools");
			}
			return { seeBoard, onSessionStart };
		}

		it("reconstructs a human move from a tic-tac-toe-save custom entry without a later toolResult", async () => {
			const { seeBoard, onSessionStart } = setupTicTacToe();
			const branch = [
				{
					type: "custom",
					customType: "tic-tac-toe-save",
					data: {
						board: [
							["X", " ", " "],
							[" ", " ", " "],
							[" ", " ", " "],
						],
						agentCursorRow: 0,
						agentCursorCol: 0,
						status: "playing",
						currentTurn: "O",
					},
				},
			];

			await onSessionStart({}, {
				sessionManager: { getBranch: () => branch },
			} as unknown as ExtensionContext);

			const res = await seeBoard.execute("call-1", {}, undefined, undefined, {} as ExtensionToolContext);
			const details = res.details as {
				board: string[][];
				currentTurn: string;
				status: string;
			};
			expect(details.board[0][0]).toBe("X");
			expect(details.currentTurn).toBe("O");
			expect(details.status).toBe("playing");
		});

		it("reconstructs a human-winning final board from a tic-tac-toe-save custom entry", async () => {
			const { seeBoard, onSessionStart } = setupTicTacToe();
			const branch = [
				{
					type: "custom",
					customType: "tic-tac-toe-save",
					data: {
						board: [
							["X", "X", "X"],
							["O", "O", " "],
							[" ", " ", " "],
						],
						agentCursorRow: 1,
						agentCursorCol: 2,
						status: "win_X",
						currentTurn: "X",
					},
				},
			];

			await onSessionStart({}, {
				sessionManager: { getBranch: () => branch },
			} as unknown as ExtensionContext);

			const res = await seeBoard.execute("call-2", {}, undefined, undefined, {} as ExtensionToolContext);
			const details = res.details as {
				board: string[][];
				status: string;
			};
			expect(details.board[0]).toEqual(["X", "X", "X"]);
			expect(details.status).toBe("win_X");
		});

		it("ignores malformed custom save entries while still applying valid toolResult entries", async () => {
			const { seeBoard, onSessionStart } = setupTicTacToe();
			const branch = [
				{
					type: "message",
					message: {
						role: "toolResult",
						toolName: "tic_tac_toe",
						details: {
							board: [
								["X", "O", " "],
								[" ", " ", " "],
								[" ", " ", " "],
							],
							agentCursorRow: 0,
							agentCursorCol: 0,
							status: "playing",
							currentTurn: "X",
						},
					},
				},
				{
					type: "custom",
					customType: "tic-tac-toe-save",
					data: { board: "corrupted", status: "playing" },
				},
			];

			await onSessionStart({}, {
				sessionManager: { getBranch: () => branch },
			} as unknown as ExtensionContext);

			const res = await seeBoard.execute("call-3", {}, undefined, undefined, {} as ExtensionToolContext);
			const details = res.details as { board: string[][]; currentTurn: string };
			expect(details.board[0]).toEqual(["X", "O", " "]);
			expect(details.currentTurn).toBe("X");
		});
	});

	describe("space-invaders malformed saved state resilience (S02R0-S02-F)", () => {
		function setupSpaceInvaders() {
			let command: Omit<RegisteredCommand, "name"> | undefined;
			const api = {
				registerCommand(_name: string, options: Omit<RegisteredCommand, "name">) {
					command = options;
				},
				appendEntry() {},
			} as unknown as ExtensionAPI;

			spaceInvadersExtension(api);
			if (!command) throw new Error("space-invaders extension did not register /invaders");
			return command;
		}

		it.each([
			{ name: "missing bullets array", data: { player: { x: 30, lives: 3 }, aliens: [], shields: [] } },
			{ name: "non-array aliens", data: { player: { x: 30, lives: 3 }, aliens: "bad", bullets: [], shields: [] } },
			{ name: "null player", data: { player: null, aliens: [], bullets: [], shields: [] } },
			{
				name: "malformed shields and negative lives",
				data: {
					player: { x: 30, lives: -2 },
					aliens: [{ x: 10, y: 2, type: 99, alive: true }],
					alienDirection: 1,
					alienMoveCounter: 0,
					alienMoveDelay: 10,
					alienDropping: false,
					bullets: [],
					shields: [{ x: 8, segments: null }],
					score: 0,
					highScore: 0,
					level: 1,
					gameOver: false,
					victory: false,
					alienShootCounter: 0,
				},
			},
		])("falls back to fresh state without throwing on $name", async ({ data }) => {
			vi.useFakeTimers();
			const command = setupSpaceInvaders();
			let captured: DisposableComponent | undefined;

			const ctx = {
				mode: "tui",
				sessionManager: {
					getEntries: () => [{ type: "custom", customType: "space-invaders-save", data }],
				},
				ui: {
					notify: vi.fn(),
					custom: async (
						factory: (tui: unknown, theme: unknown, kb: unknown, done: () => void) => DisposableComponent,
					) => {
						captured = factory({ requestRender: vi.fn() }, {}, {}, () => {});
					},
				},
			} as unknown as ExtensionCommandContext;

			try {
				await command.handler("", ctx);
				expect(captured).toBeDefined();
				// If it improperly resumed as paused, unpause so timer ticks run too.
				captured!.handleInput?.(" ");
				expect(() => captured!.render(80)).not.toThrow();
				expect(() => vi.advanceTimersByTime(500)).not.toThrow();
			} finally {
				captured?.dispose?.();
			}
		});

		it("restores a valid saved state in paused mode with its saved score", async () => {
			vi.useFakeTimers();
			const command = setupSpaceInvaders();
			let captured: DisposableComponent | undefined;
			const validSave = {
				player: { x: 25, lives: 2 },
				aliens: [{ x: 10, y: 4, type: 1, alive: true }],
				alienDirection: 1,
				alienMoveCounter: 0,
				alienMoveDelay: 10,
				alienDropping: false,
				bullets: [{ x: 25, y: 12, direction: -1 }],
				shields: [
					{
						x: 8,
						segments: [
							[true, true, true, true],
							[true, true, true, true],
							[true, false, false, true],
						],
					},
				],
				score: 140,
				highScore: 200,
				level: 2,
				gameOver: false,
				victory: false,
				alienShootCounter: 0,
			};

			const ctx = {
				mode: "tui",
				sessionManager: {
					getEntries: () => [{ type: "custom", customType: "space-invaders-save", data: validSave }],
				},
				ui: {
					notify: vi.fn(),
					custom: async (
						factory: (tui: unknown, theme: unknown, kb: unknown, done: () => void) => DisposableComponent,
					) => {
						captured = factory({ requestRender: vi.fn() }, {}, {}, () => {});
					},
				},
			} as unknown as ExtensionCommandContext;

			try {
				await command.handler("", ctx);
				const output = captured!.render(80).join("\n");
				expect(output).toContain("PAUSED");
				expect(output).toContain("140");
			} finally {
				captured?.dispose?.();
			}
		});
	});

	describe("snake rendering boundary and full-board victory (S02R1-6, S02R1-7)", () => {
		function setupSnake() {
			let command: Omit<RegisteredCommand, "name"> | undefined;
			const api = {
				registerCommand(_name: string, options: Omit<RegisteredCommand, "name">) {
					command = options;
				},
				appendEntry() {},
			} as unknown as ExtensionAPI;

			snakeExtension(api);
			if (!command) throw new Error("snake extension did not register /snake");
			return command;
		}

		async function openSnake(entries: unknown[] = []): Promise<DisposableComponent> {
			const command = setupSnake();
			let captured: DisposableComponent | undefined;
			const ctx = {
				mode: "tui",
				sessionManager: {
					getEntries: () => entries,
				},
				ui: {
					notify: vi.fn(),
					custom: async (
						factory: (tui: unknown, theme: unknown, kb: unknown, done: () => void) => DisposableComponent,
					) => {
						captured = factory({ requestRender: vi.fn() }, {}, {}, () => {});
					},
				},
			} as unknown as ExtensionCommandContext;

			await command.handler("", ctx);
			if (!captured) throw new Error("snake component was not constructed");
			return captured;
		}

		it("renders narrow widths 1, 2, 3, and 4 without throwing and keeps output bounded (S02R1-6)", async () => {
			vi.useFakeTimers();
			const component = await openSnake();
			try {
				for (const width of [1, 2, 3, 4]) {
					const lines = component.render(width);
					expect(lines.length).toBeGreaterThan(0);
					for (const line of lines) {
						expect(visibleWidth(line)).toBeLessThanOrEqual(width);
					}
				}
			} finally {
				component.dispose?.();
			}
		});

		it("terminates in a won/game-over state instead of looping forever when snake fills the board (S02R1-7)", async () => {
			vi.useFakeTimers();
			// Guard against synchronous infinite rejection loop in spawnFood.
			let randomCalls = 0;
			vi.spyOn(Math, "random").mockImplementation(() => {
				randomCalls++;
				if (randomCalls > 5000) {
					throw new Error("spawnFood entered an infinite loop on a full board");
				}
				return 0;
			});

			// Build a 599-cell snake occupying every cell of the 40x15 board except (0, 0).
			// Head is at (1, 0) moving left into the final empty cell (0, 0) where food sits.
			const snake: Array<{ x: number; y: number }> = [];
			for (let x = 1; x < 40; x++) {
				snake.push({ x, y: 0 });
			}
			for (let y = 1; y < 15; y++) {
				for (let x = 0; x < 40; x++) {
					snake.push({ x, y });
				}
			}

			const savedState = {
				snake,
				food: { x: 0, y: 0 },
				direction: "left",
				nextDirection: "left",
				score: 5960,
				gameOver: false,
				highScore: 5960,
			};

			const component = await openSnake([{ type: "custom", customType: "snake-save", data: savedState }]);
			try {
				// Resume paused saved state and advance one tick so head eats the final food at (0, 0).
				component.handleInput?.("a");
				vi.advanceTimersByTime(100);

				const output = component.render(90).join("\n");
				expect(output).toMatch(/WIN|GAME OVER/i);
			} finally {
				component.dispose?.();
			}
		});
	});
});
