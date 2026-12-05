// Timeline of the 3D easter egg: its easing curves (all clamped to 0..1), the flight, the sliding puzzle's cycle
// and the spin locked to it.

export function clamp01(value: number): number {
	return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** Quintic smoothstep. */
export function smooth(value: number): number {
	const t = clamp01(value);
	return t * t * t * (t * (t * 6 - 15) + 10);
}

export function easeOut(value: number): number {
	const t = 1 - clamp01(value);
	return 1 - t * t * t;
}

export const FLY_START = 0.1;
export const FLY_DURATION = 1.3;

// The sliding puzzle: after the model spun for a while, blocks slide into free neighboring cells, a few at a time.
// Each cycle shuffles, flies every block back home, and holds the model briefly.
export const PUZZLE_START = FLY_START + FLY_DURATION + 3;
export const PUZZLE_STEP = 0.3;
export const PUZZLE_STEPS = 12;
export const PUZZLE_RETURN = 1;
export const PUZZLE_HOLD = 0.6;
export const PUZZLE_CYCLE = PUZZLE_STEP * PUZZLE_STEPS + PUZZLE_RETURN + PUZZLE_HOLD;

// The spin is locked to the puzzle: one turn per cycle, facing the camera in the middle of each hold.
const SPIN_RAMP = 1.4;
const SPIN_SPEED = (Math.PI * 2) / PUZZLE_CYCLE;
// How much the spin slows down while facing the camera (and speeds up while facing away), from 0 to 1.
const SPIN_LINGER = 0.6;
const FIRST_FRONT_VIEW = PUZZLE_START + PUZZLE_STEP * PUZZLE_STEPS + PUZZLE_RETURN + PUZZLE_HOLD / 2;

/** Uniform spin that accelerates from rest over SPIN_RAMP, then turns at SPIN_SPEED. */
function baseSpinPhase(time: number): number {
	const elapsed = time - FLY_START;
	if (elapsed <= 0) return 0;
	const u = elapsed / SPIN_RAMP;
	// Integral of the quintic smoothstep ramp.
	if (u < 1) return SPIN_SPEED * SPIN_RAMP * (u ** 6 - 3 * u ** 5 + 2.5 * u ** 4);
	return SPIN_SPEED * (SPIN_RAMP * 0.5 + elapsed - SPIN_RAMP);
}

// Extra rotation added during the flight, so the phase is a whole number of turns at every assembled front view.
const SPIN_ALIGNMENT = Math.PI * 2 - (baseSpinPhase(FIRST_FRONT_VIEW) % (Math.PI * 2));

/** Spin phase: whole turns exactly when the reassembled model faces the camera. */
export function spinPhase(time: number): number {
	return baseSpinPhase(time) + SPIN_ALIGNMENT * smooth((time - FLY_START) / FLY_DURATION);
}

/** Yaw of the model. It matches the phase at whole turns but lingers there, so the model reads from the front. */
export function spinAngle(time: number): number {
	const phase = spinPhase(time);
	return phase - SPIN_LINGER * Math.sin(phase);
}
