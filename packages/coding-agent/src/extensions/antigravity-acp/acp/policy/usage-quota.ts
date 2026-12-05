import { AntigravityAcpError } from "../protocol/errors.ts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export interface AntigravityQuotaSnapshot {
	at: number;
	groups: { displayName: string; buckets: { window: string; remainingFraction: number; resetTime?: string }[] }[];
}

const GROUP = /^- \*\*(.+)\*\*$/u;
const BUCKET = /^ {2}- \*\*(.+?):\*\* (\d+)% remaining(?: \(resets (.+)\))?$/u;
const RESET = new RegExp(`^(${MONTHS.join("|")}) (\\d{1,2}), (\\d{4}), (\\d{2}):(\\d{2}) UTC$`, "u");

/** Parses the Quota Limits section of agy's `/usage` reply; buckets reported as units or Available carry no fraction and are skipped. */
export function parseUsageQuota(text: string, now = Date.now()): AntigravityQuotaSnapshot {
	const section = /^### Quota Limits$([\s\S]*?)(?=^### |(?![\s\S]))/mu.exec(text)?.[1] ?? "";
	const groups: AntigravityQuotaSnapshot["groups"] = [];
	let notice: string | undefined;
	for (const line of section.split("\n")) {
		const group = GROUP.exec(line);
		if (group?.[1] !== undefined) {
			groups.push({ displayName: group[1], buckets: [] });
			continue;
		}
		const bucket = BUCKET.exec(line);
		const currentGroup = groups.at(-1);
		if (bucket && currentGroup) {
			const [, label, percent, reset] = bucket;
			if (label !== undefined && percent !== undefined) {
				const resetTime = reset ? resetIso(reset) : undefined;
				currentGroup.buckets.push({
					window: /weekly/iu.test(label) ? "weekly" : /five hour/iu.test(label) ? "5h" : label,
					remainingFraction: Number(percent) / 100,
					...(resetTime ? { resetTime } : {}),
				});
			}
			continue;
		}
		if (line.startsWith("- ")) notice ??= line.slice(2);
	}
	if (!groups.length) {
		throw new AntigravityAcpError("protocol", `Antigravity /usage reply had no quota groups: ${notice ?? "empty"}`);
	}
	return { at: now, groups };
}

function resetIso(text: string): string | undefined {
	const match = RESET.exec(text);
	if (!match) return undefined;
	const [, month, dayText, yearText, hoursText, minutesText] = match;
	if (month === undefined) return undefined;
	const monthIndex = MONTHS.indexOf(month);
	if (monthIndex < 0) return undefined;
	const year = Number(yearText);
	const day = Number(dayText);
	const hours = Number(hoursText);
	const minutes = Number(minutesText);
	const timestamp = Date.UTC(year, monthIndex, day, hours, minutes);
	if (!Number.isFinite(timestamp)) return undefined;
	const date = new Date(timestamp);
	if (
		Number.isNaN(date.getTime()) ||
		date.getUTCFullYear() !== year ||
		date.getUTCMonth() !== monthIndex ||
		date.getUTCDate() !== day ||
		date.getUTCHours() !== hours ||
		date.getUTCMinutes() !== minutes
	) {
		return undefined;
	}
	return date.toISOString();
}
