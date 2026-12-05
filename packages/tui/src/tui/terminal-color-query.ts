import { parseOscColorResponse, type RgbColor, type TerminalColors } from "../color/terminal-colors.ts";

type PendingTerminalColorQuery = {
	foreground?: RgbColor | undefined;
	background?: RgbColor | undefined;
	palette: Array<RgbColor | undefined>;
	/** Targets that already replied, so duplicates do not count twice. */
	replied: Set<string>;
	/**
	 * Receives the result: the promise's resolve until the timeout, then `onLateReply`. Unset once the
	 * query completed (on the DA1 reply or once every color replied); later replies are ignored.
	 */
	deliver: ((colors: TerminalColors) => void) | undefined;
	/** Unset once the timeout fired, so `deliver` is `onLateReply` from then on. */
	timer: NodeJS.Timeout | undefined;
};

const TERMINAL_PALETTE_SIZE = 16;
/** OSC 10 and 11 plus OSC 4 for every palette color. */
const TERMINAL_COLOR_REPLY_COUNT = 2 + TERMINAL_PALETTE_SIZE;
/**
 * Default colors, palette colors 0-15, and a trailing primary device attributes (DA1) request.
 * Every terminal answers DA1 and terminals answer in order, so the DA1 reply marks the end of
 * the color replies, including for terminals that ignore the color queries.
 */
const TERMINAL_COLOR_QUERY = `\x1b]10;?\x07\x1b]11;?\x07${Array.from(
	{ length: TERMINAL_PALETTE_SIZE },
	(_, index) => `\x1b]4;${index};?\x07`,
).join("")}\x1b[c`;
const DEVICE_ATTRIBUTES_RESPONSE_PATTERN = /^\x1b\[\?[\d;]*c$/;

function queryResult(query: PendingTerminalColorQuery): TerminalColors {
	const palette = query.palette.every((color) => color !== undefined) ? (query.palette as RgbColor[]) : undefined;
	return { foreground: query.foreground, background: query.background, palette };
}

function completeQuery(query: PendingTerminalColorQuery): void {
	const deliver = query.deliver;
	query.deliver = undefined;
	clearTimeout(query.timer);
	deliver?.(queryResult(query));
}

/**
 * Terminal color queries waiting for their DA1 reply, oldest first. Terminals answer in order, so
 * color replies belong to the oldest one. Queries stay queued after a timeout to collect late replies.
 */
export class TerminalColorQueries {
	private readonly pending: PendingTerminalColorQuery[] = [];

	/** Write one query with `write` and track it. See TUI.queryTerminalColors. */
	query(
		write: (data: string) => void,
		{ timeoutMs, onLateReply }: { timeoutMs: number; onLateReply?: ((colors: TerminalColors) => void) | undefined },
	): Promise<TerminalColors> {
		return new Promise((resolve) => {
			const query: PendingTerminalColorQuery = {
				palette: Array.from({ length: TERMINAL_PALETTE_SIZE }, () => undefined),
				replied: new Set(),
				deliver: resolve,
				timer: undefined,
			};
			// Resolve with the replies so far, and keep collecting late replies for `onLateReply`.
			query.timer = setTimeout(() => {
				query.timer = undefined;
				query.deliver = onLateReply;
				resolve(queryResult(query));
			}, timeoutMs);
			this.pending.push(query);
			write(TERMINAL_COLOR_QUERY);
		});
	}

	/** Consume `data` when it is a reply to the oldest pending query. */
	consume(data: string): boolean {
		const query = this.pending[0];
		if (!query) {
			return false;
		}
		if (DEVICE_ATTRIBUTES_RESPONSE_PATTERN.test(data)) {
			this.pending.shift();
			completeQuery(query);
			return true;
		}

		const response = parseOscColorResponse(data);
		if (!response) {
			return false;
		}
		const { target, rgb } = response;
		const key = String(target);
		if (!query.deliver || query.replied.has(key)) {
			return true;
		}
		query.replied.add(key);
		if (target === "foreground") {
			query.foreground = rgb;
		} else if (target === "background") {
			query.background = rgb;
		} else if (target < TERMINAL_PALETTE_SIZE) {
			query.palette[target] = rgb;
		}
		if (query.replied.size === TERMINAL_COLOR_REPLY_COUNT) {
			completeQuery(query);
		}
		return true;
	}

	/**
	 * Empty the queue. A query left unanswered at stop() would otherwise stay first and take the replies
	 * of the next query after start(). Pending ones resolve with what arrived; timed-out ones drop `onLateReply`.
	 */
	settle(): void {
		for (const query of this.pending) {
			if (query.timer === undefined) query.deliver = undefined;
			else completeQuery(query);
		}
		this.pending.length = 0;
	}
}
