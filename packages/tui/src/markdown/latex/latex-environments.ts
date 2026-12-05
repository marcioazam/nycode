// Pure helpers that scan the raw source of \begin{...}...\end{...} environments.

function isUnescapedAt(source: string, index: number): boolean {
	let backslashes = 0;
	for (let i = index - 1; i >= 0 && source[i] === "\\"; i--) {
		backslashes++;
	}
	return backslashes % 2 === 0;
}

export function findEnvironmentEnd(source: string, start: number, environment: string): number {
	const beginMarker = `\\begin{${environment}}`;
	const endMarker = `\\end{${environment}}`;
	let depth = 1;
	// Each marker is searched forward only: the next begin and end positions are kept until they are consumed, so
	// one call reads the source about twice, whatever the nesting.
	let nextBegin = source.indexOf(beginMarker, start);
	let nextEnd = source.indexOf(endMarker, start);
	while (nextEnd >= 0) {
		if (nextBegin >= 0 && nextBegin < nextEnd) {
			if (isUnescapedAt(source, nextBegin)) {
				depth++;
			}
			nextBegin = source.indexOf(beginMarker, nextBegin + beginMarker.length);
		} else {
			if (isUnescapedAt(source, nextEnd)) {
				depth--;
				if (depth === 0) {
					return nextEnd;
				}
			}
			nextEnd = source.indexOf(endMarker, nextEnd + endMarker.length);
		}
	}
	return -1;
}

export function splitEnvironmentRows(body: string): string[] {
	const rows: string[] = [];
	let start = 0;
	let envDepth = 0;
	let index = 0;
	while (index < body.length) {
		if (body[index] === "\\") {
			if (body[index + 1] === "\\") {
				if (envDepth === 0) {
					rows.push(body.slice(start, index));
					index += 2;
					if (body[index] === "[") {
						const bracketEnd = body.indexOf("]", index + 1);
						if (bracketEnd >= 0 && !body.slice(index + 1, bracketEnd).includes("\n")) {
							index = bracketEnd + 1;
						}
					}
					start = index;
					continue;
				}
				index += 2;
				continue;
			}
			if (body.startsWith("\\begin{", index)) {
				const close = body.indexOf("}", index + 7);
				if (close >= 0) {
					envDepth++;
					index = close + 1;
					continue;
				}
			} else if (body.startsWith("\\end{", index)) {
				const close = body.indexOf("}", index + 5);
				if (close >= 0) {
					if (envDepth > 0) envDepth--;
					index = close + 1;
					continue;
				}
			}
			index += 2;
			continue;
		}
		index++;
	}
	rows.push(body.slice(start));
	return rows;
}

export function splitEnvironmentCells(row: string): string[] {
	const cells: string[] = [];
	let start = 0;
	let envDepth = 0;
	let index = 0;
	while (index < row.length) {
		if (row[index] === "\\") {
			if (row.startsWith("\\begin{", index)) {
				const close = row.indexOf("}", index + 7);
				if (close >= 0) {
					envDepth++;
					index = close + 1;
					continue;
				}
			} else if (row.startsWith("\\end{", index)) {
				const close = row.indexOf("}", index + 5);
				if (close >= 0) {
					if (envDepth > 0) envDepth--;
					index = close + 1;
					continue;
				}
			}
			index += 2;
			continue;
		}
		if (row[index] === "&" && envDepth === 0) {
			cells.push(row.slice(start, index));
			start = index + 1;
		}
		index++;
	}
	cells.push(row.slice(start));
	return cells;
}
