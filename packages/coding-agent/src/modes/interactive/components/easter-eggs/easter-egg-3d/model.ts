// The 3D easter egg's model: a bitmap built from one block per pixel (Armin), and the sliding puzzle that shuffles
// its blocks.

import { ARMIN_HEIGHT, ARMIN_WIDTH, isArminPixel } from "../armin.ts";
import type { Rgb } from "./color.ts";
import { hash } from "./hash.ts";
import { PUZZLE_STEPS } from "./timeline.ts";

export const DEPTH = 0.7;

/** Grid position of a block: column and row in the bitmap, and layer (-1, 0, 1) in depth. */
export type Cell3 = readonly [number, number, number];

/** A bitmap built from one block per foreground pixel. Each is a block that the puzzle slides around. */
export interface Model {
	/** Bitmap size in pixels. */
	columns: number;
	rows: number;
	blocks: Array<{ home: Cell3; color: Rgb }>;
	/** Camera distance from the model's center, in pixels. */
	cameraDistance: number;
	/** Farthest distance of any block corner from the center, with blocks on the outer depth layers. */
	radius: number;
	/** Largest share of the screen width the spinning model covers. */
	widthShare: number;
	/** Number of blocks the puzzle moves per step, given a random number from 0 to 1. */
	puzzleMoves: (random: number) => number;
}

function createModel(
	columns: number,
	rows: number,
	pixel: (column: number, row: number) => Rgb | undefined,
	options: Pick<Model, "cameraDistance" | "widthShare"> & {
		puzzleMoves: (random: number, blockCount: number) => number;
	},
): Model {
	const blocks: Model["blocks"] = [];
	for (let row = 0; row < rows; row++) {
		for (let column = 0; column < columns; column++) {
			const color = pixel(column, row);
			if (color) blocks.push({ home: [column, row, 0], color });
		}
	}
	return {
		columns,
		rows,
		blocks,
		cameraDistance: options.cameraDistance,
		radius: Math.hypot(columns / 2, rows / 2, 1 + DEPTH / 2),
		widthShare: options.widthShare,
		puzzleMoves: (random) => options.puzzleMoves(random, blocks.length),
	};
}

export function arminModel(color: Rgb): Model {
	return createModel(ARMIN_WIDTH, ARMIN_HEIGHT, (column, row) => (isArminPixel(column, row) ? color : undefined), {
		// Far enough that the perspective stays mild for a figure about 36 blocks tall.
		cameraDistance: 80,
		widthShare: 0.45,
		puzzleMoves: (random, blockCount) => Math.round(blockCount * (0.03 + random * 0.04)),
	});
}

const PUZZLE_MOVES: Cell3[] = [
	[1, 0, 0],
	[-1, 0, 0],
	[0, 1, 0],
	[0, -1, 0],
	[1, 0, 0],
	[-1, 0, 0],
	[0, 1, 0],
	[0, -1, 0],
	[0, 0, 1],
	[0, 0, -1],
];

/** Block positions after each step of one shuffle cycle, starting at home. Deterministic per cycle. */
export function shuffleSteps(model: Model, cycle: number): Cell3[][] {
	const { columns, rows } = model;
	let positions: Cell3[] = model.blocks.map((block) => block.home);
	const steps = [positions];
	const lastMoved = new Set<number>();
	let random = cycle * 7_919 + 1;
	const next = () => hash(random++);
	const key = ([x, y, z]: Cell3) => ((z + 1) * rows + y) * columns + x;
	for (let step = 0; step < PUZZLE_STEPS; step++) {
		const occupied = new Set(positions.map(key));
		const nextPositions = [...positions];
		const moved = new Set<number>();
		const moveCount = model.puzzleMoves(next());
		for (let move = 0; move < moveCount; move++) {
			const candidates: Array<{ block: number; target: Cell3 }> = [];
			for (const [block, [x, y, z]] of positions.entries()) {
				if (moved.has(block)) continue;
				for (const [dx, dy, dz] of PUZZLE_MOVES) {
					const target: Cell3 = [x + dx, y + dy, z + dz];
					if (target[0] < 0 || target[0] >= columns || target[1] < 0 || target[1] >= rows) continue;
					if (target[2] < -1 || target[2] > 1 || occupied.has(key(target))) continue;
					candidates.push({ block, target });
				}
			}
			// Prefer blocks that did not just move, so the puzzle does not look like one block jittering.
			const fresh = candidates.filter((candidate) => !lastMoved.has(candidate.block));
			const pool = fresh.length > 0 ? fresh : candidates;
			const choice = pool[Math.floor(next() * pool.length)];
			if (!choice) break;
			occupied.add(key(choice.target));
			nextPositions[choice.block] = choice.target;
			moved.add(choice.block);
		}
		lastMoved.clear();
		for (const block of moved) lastMoved.add(block);
		positions = nextPositions;
		steps.push(positions);
	}
	return steps;
}
