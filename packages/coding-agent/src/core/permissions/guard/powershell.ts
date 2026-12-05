// PowerShell rules of the native guard: baseline Bash checks plus PowerShell-specific destructive delete,
// disk/power commands, secret/credential read, download-and-execute, Invoke-Expression, elevation,
// execution-policy, forced process termination, -EncodedCommand, `cmd /c` and `wsl` checks.
import { checkBash, MAX_CMD, MAX_DEPTH } from "./bash/rules.ts";
import type { Finding } from "./lex/tokens.ts";
import { checkCmdPayload } from "./ps/cmd-exe.ts";
import { catastrophicPsTarget, directoryTarget, isPsSecretPath } from "./ps/paths.ts";
import {
	ASSIGN_VAR_RE,
	cmdletName,
	isAssignOp,
	isCallOperator,
	isParamPrefix,
	isSwitchEnabled,
	type PsParam,
	type PsWord,
	parseParam,
	scanBalanced,
	splitPsSegments,
	stripQuotes,
	tokenizePs,
	words,
} from "./ps/syntax.ts";

const HARD_DEPTH = 24;
const DEEP_ASK: Finding = ["ask", `shell aninhado além de ${MAX_DEPTH} níveis`];
const DOWNLOAD_EXEC_REASON = "download com execução direta em PowerShell";

const DESTRUCTIVE_CMDS = words(
	"format-volume clear-disk initialize-disk stop-computer restart-computer format format.com diskpart",
);
const ELEVATE_CMDS = words("start-process saps start");
const STOP_PROCESS_CMDS = words("stop-process spps kill");
const REMOVE_CMDS = words("remove-item ri rm rmdir rd del erase");
const SHORT_FORCE_REMOVE_CMDS = words("rm rmdir rd del erase");
const CD_CMDS = words("set-location sl cd chdir push-location pushd");
const READ_CMDS = words(
	"get-content gc cat type import-csv import-clixml import-powershelldatafile format-hex fhx copy-item cpi copy cp move-item mi move mv compress-archive",
);
const SELECT_STRING_CMDS = words("select-string sls");
const FETCH_CMDS = words("invoke-webrequest iwr invoke-restmethod irm curl wget start-bitstransfer");
const IEX_CMDS = words("invoke-expression iex");
const PS_SHELLS = words("powershell powershell.exe pwsh pwsh.exe");
const EXEC_CMDS = words(
	"invoke-expression iex invoke-command icm powershell powershell.exe pwsh pwsh.exe cmd cmd.exe sh bash zsh dash ash python python3 node perl ruby",
);
const COMMON_NON_PATH_OPTS =
	"-include -exclude -outvariable -errorvariable -erroraction -warningaction -informationaction";
const REMOVE_NON_PATH_OPTS = words(`-filter -credential -stream ${COMMON_NON_PATH_OPTS}`);
const READ_NON_PATH_OPTS = words(
	`-totalcount -head -first -tail -last -readcount -delimiter -encoding -filter -credential -stream -destination ${COMMON_NON_PATH_OPTS}`,
);
const SELECT_NON_PATH_OPTS = words(`-pattern -encoding -context -culture ${COMMON_NON_PATH_OPTS}`);
// Options of powershell.exe and pwsh that take a value: the word after one is not the command to run.
const SHELL_VALUE_OPTS = [
	...["-executionpolicy", "-windowstyle", "-inputformat", "-outputformat", "-configurationname"],
	...["-workingdirectory", "-settingsfile", "-custompipename", "-version"],
];
const SHELL_VALUE_SHORT = words("-ep -if -of -wd -w -v -o");
const WSL_VALUE_OPTS = words("-d --distribution -u --user --cd --shell-type");

const SECRET_READ_REASON = "leitura de segredo bloqueada";
const FETCH_METHOD_RE =
	/(?:\.download(?:string|data|file)\s*\(|\.getstringasync\s*\(|(?:system\.)?net\.(?:webclient|http\.httpclient))/i;
const DOTNET_READ_RE =
	/\[(?:system\.)?io\.(?:file|streamreader)\]::(?:readalltext|readalllines|readallbytes|readlines|opentext|openread|open|new)\s*\(/gi;
const SCRIPTBLOCK_CREATE_RE = /\[(?:system\.management\.automation\.)?scriptblock\]::create\s*\(/i;
// Code a string literal hands to the engine: `[scriptblock]::Create('...')` and `$ExecutionContext.InvokeCommand.InvokeScript('...')`.
const SCRIPT_EVAL_RE = /(?:\[(?:system\.management\.automation\.)?scriptblock\]::create|\.invokescript)\s*\(/gi;
const FILE_VAR_READ_RE = /\$\{([^}]+)\}/g;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
// `/c` is `-c` for Windows PowerShell: a lone `/word` is a parameter of the shell, `/usr/bin/x` is a path.
const SLASH_PARAM_RE = /^\/[a-z?]+(?::.*)?$/i;
const QUOTED_GROUP_RE = /^\(\s*['"]/;
const EXE_SUFFIX_RE = /(?<=[\w-])\.exe(?![\w.-])/gi;

const isPathParam = (name: string): boolean =>
	isParamPrefix(name, "-path", 2) || isParamPrefix(name, "-literalpath", 3) || name === "-lp" || name === "-pspath";

function splitPathCandidate(word: PsWord): string[] {
	if (word.quoted) return [word.value];
	return word.value
		.split(",")
		.map((part) => stripQuotes(part))
		.filter((part) => part !== "");
}

function hasRunAsVerb(args: PsWord[]): boolean {
	for (const [i, arg] of args.entries()) {
		const param = parseParam(arg);
		if (!param || !isParamPrefix(param.name, "-verb", 2)) continue;
		const value = param.attached !== undefined ? stripQuotes(param.attached) : args[i + 1]?.value;
		if (value?.toLowerCase() === "runas") return true;
	}
	return false;
}

function checkRemoveItem(name: string, args: PsWord[]): Finding[] {
	const found: Finding[] = [];
	let rec = false;
	let force = false;
	const targets: string[] = [];
	const allowShortForce = SHORT_FORCE_REMOVE_CMDS.has(name);

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === undefined) break;
		const param = parseParam(arg);
		if (!param) {
			targets.push(...splitPathCandidate(arg));
			continue;
		}
		const { name: pName, attached } = param;
		if (isParamPrefix(pName, "-recurse", 2) || pName === "--recursive") {
			if (isSwitchEnabled(attached)) rec = true;
		} else if (isParamPrefix(pName, "-force", 3) || pName === "--force" || (allowShortForce && pName === "-f")) {
			if (isSwitchEnabled(attached)) force = true;
		} else if (attached === undefined && /^-[rfiv]+$/i.test(pName) && pName.length > 2) {
			if (pName.includes("r")) rec = true;
			if (pName.includes("f")) force = true;
		} else if (isPathParam(pName)) {
			if (attached !== undefined) targets.push(...attached.split(",").map(stripQuotes).filter(Boolean));
			else {
				const next = args[i + 1];
				if (next !== undefined) {
					targets.push(...splitPathCandidate(next));
					i++;
				}
			}
		} else if (
			attached === undefined &&
			[...REMOVE_NON_PATH_OPTS].some((o) => o.startsWith(pName) && pName.length >= 3)
		) {
			if (i + 1 < args.length) i++;
		}
	}

	if (rec && targets.some(catastrophicPsTarget)) {
		found.push(["deny", "Remove-Item recursivo em diretório raiz, home ou sistema"]);
	}
	if (rec && force) found.push(["deny", "Remove-Item recursivo forçado"]);
	else if (rec) found.push(["ask", "Remove-Item recursivo"]);
	return found;
}

function collectReadTargets(
	args: PsWord[],
	nonPathOpts: Set<string>,
	skipFirstPositionalWithoutPattern: boolean,
): string[] {
	const targets: string[] = [];
	const positional: string[] = [];
	let hasExplicitPattern = false;

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === undefined) break;
		const param = parseParam(arg);
		if (!param) {
			positional.push(...splitPathCandidate(arg));
			continue;
		}
		const { name: pName, attached } = param;
		if (isParamPrefix(pName, "-pattern", 4)) {
			hasExplicitPattern = true;
			if (attached === undefined && i + 1 < args.length) i++;
		} else if (isPathParam(pName)) {
			if (attached !== undefined) targets.push(...attached.split(",").map(stripQuotes).filter(Boolean));
			else {
				const next = args[i + 1];
				if (next !== undefined) {
					targets.push(...splitPathCandidate(next));
					i++;
				}
			}
		} else if (attached === undefined && [...nonPathOpts].some((o) => o.startsWith(pName) && pName.length >= 3)) {
			if (i + 1 < args.length) i++;
		}
	}

	return [
		...targets,
		...(skipFirstPositionalWithoutPattern && !hasExplicitPattern ? positional.slice(1) : positional),
	];
}

function checkDotNetReads(wordsList: PsWord[], cwd: string): Finding[] {
	const found: Finding[] = [];
	for (const word of wordsList) {
		if (word.quoted) continue;
		const text = word.raw;
		for (const match of text.matchAll(DOTNET_READ_RE)) {
			const [, argList] = scanBalanced(text, (match.index ?? 0) + match[0].length - 1, "(", ")");
			const firstArg = argList.split(",")[0]?.trim() ?? "";
			if (firstArg && isPsSecretPath(firstArg, cwd)) {
				found.push(["deny", `${SECRET_READ_REASON}: ${stripQuotes(firstArg)}`]);
			}
		}
		for (const match of text.matchAll(FILE_VAR_READ_RE)) {
			const candidate = match[1] ?? "";
			if (
				(candidate.includes("/") || candidate.includes("\\") || candidate.includes(":")) &&
				isPsSecretPath(candidate, cwd)
			) {
				found.push(["deny", `${SECRET_READ_REASON}: ${candidate}`]);
			}
		}
	}
	return found;
}

/** The scripts a word hands to the engine as a string literal (`[scriptblock]::Create('...')`), checked as code. */
function checkEvaluatedLiterals(raw: string, cwd: string, depth: number): Finding[] {
	const found: Finding[] = [];
	for (const match of raw.matchAll(SCRIPT_EVAL_RE)) {
		const [, argList] = scanBalanced(raw, (match.index ?? 0) + match[0].length - 1, "(", ")");
		const literal = stripQuotes(argList);
		if (literal !== argList.trim()) found.push(...checkPs(literal, cwd, depth + 1));
	}
	return found;
}

function hasFetchInCode(code: string, depth: number): boolean {
	if (depth > HARD_DEPTH) return false;
	if (FETCH_METHOD_RE.test(code)) return true;
	const { tokens, inners } = tokenizePs(code);
	return (
		splitPsSegments(tokens).some(([seg]) => segmentHasFetch(seg, depth + 1)) ||
		inners.some((inner) => hasFetchInCode(inner, depth + 1))
	);
}

function wordHasFetch(word: PsWord, depth: number): boolean {
	if (word.quote === "'") return false;
	if (!word.quoted && FETCH_METHOD_RE.test(word.value)) return true;
	if (word.raw.includes("(") || word.raw.includes("{")) {
		return tokenizePs(word.raw).inners.some((inner) => hasFetchInCode(inner, depth + 1));
	}
	return false;
}

function segmentHasFetch(wordsList: PsWord[], depth: number): boolean {
	const first = wordsList[0];
	if (first === undefined) return false;
	let start = isCallOperator(first) ? 1 : 0;
	const target = wordsList[start];
	const operator = wordsList[start + 1];
	if (
		target !== undefined &&
		operator !== undefined &&
		!target.quoted &&
		ASSIGN_VAR_RE.test(target.value) &&
		isAssignOp(operator)
	) {
		start += 2;
	}
	const head = wordsList[start];
	if (head === undefined) return false;
	const name = cmdletName(head.value);
	if (FETCH_CMDS.has(name)) return true;
	if (
		name === "new-object" &&
		wordsList.slice(start + 1).some((w) => /(?:system\.)?net\.(?:webclient|http\.httpclient)/i.test(w.value))
	) {
		return true;
	}
	return wordsList.slice(start).some((w) => wordHasFetch(w, depth));
}

/** Lowercase, with `${name}` written `$name`: both spell one variable. */
const plainVariables = (text: string): string => text.toLowerCase().replaceAll(/\$\{([^}]*)\}/g, "$$$1");

function referencesFetchedVar(wordsList: PsWord[], fetchedVars: Set<string>): boolean {
	if (fetchedVars.size === 0) return false;
	for (const word of wordsList) {
		if (word.quote === "'") continue;
		const lower = plainVariables(word.value);
		for (const v of fetchedVars) {
			const idx = lower.indexOf(v);
			if (idx >= 0) {
				const after = lower[idx + v.length];
				if (after === undefined || !/[a-z0-9_]/i.test(after)) return true;
			}
		}
	}
	return false;
}

/** Base64 as .NET reads it: whitespace between the characters is ignored. */
const compactBase64 = (text: string): string => stripQuotes(text).replace(/[ \t\r\n]/g, "");

function decodeEncodedCommand(rawB64: string): string | undefined {
	const cleaned = compactBase64(rawB64);
	if (cleaned.length < 4 || cleaned.length % 4 !== 0 || !BASE64_RE.test(cleaned)) return undefined;
	const decoded = Buffer.from(cleaned, "base64").toString("utf16le").replaceAll("\0", "");
	return decoded.trim().length > 0 ? decoded : undefined;
}

/** The script text of the words that follow `-Command` (or the first bare word): one word is the script, several are joined. */
const scriptFrom = (rest: PsWord[]): string =>
	rest.length === 1 ? (rest[0]?.value ?? "") : rest.map((word) => word.raw).join(" ");

function shellParam(word: PsWord): PsParam | undefined {
	if (!word.quoted && SLASH_PARAM_RE.test(word.value))
		return parseParam({ ...word, value: `-${word.value.slice(1)}` });
	return parseParam(word);
}

const shellOptionTakesValue = (name: string): boolean =>
	SHELL_VALUE_SHORT.has(name) || SHELL_VALUE_OPTS.some((full) => isParamPrefix(name, full, 3));

/** `cmd /c <payload>`, `cmd /k`, `cmd /r`: the payload is the rest of the line. */
function checkCmdArgs(args: PsWord[]): Finding[] {
	const at = args.findIndex((word) => !word.quoted && /^\/[ckr]/i.test(word.value));
	const switchWord = args[at];
	if (switchWord === undefined) return [];
	return checkCmdPayload([switchWord.value.slice(2), scriptFrom(args.slice(at + 1))].join(" "));
}

/** `wsl [options] <command>`: the command runs in the Linux distribution under the Bash rules. */
function checkWsl(args: PsWord[], cwd: string): Finding[] {
	const command: PsWord[] = [];
	let skipNext = false;
	for (const word of args) {
		if (command.length > 0) command.push(word);
		else if (skipNext) skipNext = false;
		else if (!word.quoted && WSL_VALUE_OPTS.has(word.value.toLowerCase())) skipNext = true;
		else if (word.quoted || !word.value.startsWith("-")) command.push(word);
	}
	return command.length === 0 ? [] : checkBash(command.map((word) => word.raw).join(" "), cwd);
}

function checkShellOptions(name: string, args: PsWord[], cwd: string, depth: number): Finding[] {
	const found: Finding[] = [];
	if (name === "cmd") found.push(...checkCmdArgs(args));
	if (name === "wsl") found.push(...checkWsl(args, cwd));
	const isPsShell = PS_SHELLS.has(name);
	for (let i = 0; i < args.length; i++) {
		const word = args[i];
		if (word === undefined) break;
		const param = isPsShell ? shellParam(word) : parseParam(word);
		if (param === undefined) {
			if (isPsShell) {
				// Windows PowerShell runs the first bare argument and what follows as -Command.
				found.push(...checkPs(scriptFrom(args.slice(i)), cwd, depth + 1));
				break;
			}
			continue;
		}
		const { name: pName, attached } = param;
		const isEncodedFlag = isPsShell
			? isParamPrefix(pName, "-encodedcommand", 2) || pName === "-ec"
			: isParamPrefix(pName, "-encodedcommand", 4);
		if (isEncodedFlag) {
			const payload = attached ?? args[++i]?.value;
			if (isPsShell || (payload !== undefined && BASE64_RE.test(compactBase64(payload)))) {
				found.push(["ask", "comando codificado em PowerShell (-EncodedCommand)"]);
				const decoded = payload !== undefined ? decodeEncodedCommand(payload) : undefined;
				if (decoded !== undefined) found.push(...checkPs(decoded, cwd, depth + 1));
			}
		} else if (isPsShell && isParamPrefix(pName, "-command", 2)) {
			const script =
				attached !== undefined
					? stripQuotes(attached)
					: i + 1 < args.length
						? scriptFrom(args.slice(i + 1))
						: undefined;
			if (script !== undefined) found.push(...checkPs(script, cwd, depth + 1));
			break;
		} else if (isPsShell && isParamPrefix(pName, "-file", 2)) {
			break;
		} else if (isPsShell && attached === undefined && shellOptionTakesValue(pName)) {
			i++;
		}
	}
	return found;
}

function checkPsSegment(
	wordsList: PsWord[],
	piped: boolean,
	prevFetch: boolean,
	fetchedVars: Set<string>,
	cwd: string,
	depth: number,
): [Finding[], boolean] {
	const first = wordsList[0];
	if (first === undefined) return [[], false];
	const found: Finding[] = checkDotNetReads(wordsList, cwd);

	const second = wordsList[1];
	if (
		wordsList.length >= 3 &&
		!first.quoted &&
		ASSIGN_VAR_RE.test(first.value) &&
		second !== undefined &&
		isAssignOp(second)
	) {
		const [rhsFindings, rhsFetched] = checkPsSegment(wordsList.slice(2), false, false, fetchedVars, cwd, depth);
		found.push(...rhsFindings);
		if (rhsFetched) fetchedVars.add(plainVariables(first.value));
		return [found, rhsFetched];
	}

	const hasFetch = segmentHasFetch(wordsList, depth);
	const receivesDownload = (argsToCheck: PsWord[]): boolean =>
		(piped && prevFetch) ||
		argsToCheck.some((w) => wordHasFetch(w, depth)) ||
		referencesFetchedVar(argsToCheck, fetchedVars);

	if (isCallOperator(first)) {
		const rest = wordsList.slice(1);
		if (receivesDownload(rest)) found.push(["deny", DOWNLOAD_EXEC_REASON]);
		if (rest.length > 0) found.push(...checkPsSegment(rest, piped, prevFetch, fetchedVars, cwd, depth)[0]);
		return [found, hasFetch];
	}

	for (const word of wordsList) {
		if (word.quoted) continue;
		if (
			SCRIPTBLOCK_CREATE_RE.test(word.raw) &&
			(wordHasFetch(word, depth) || referencesFetchedVar([word], fetchedVars))
		) {
			found.push(["deny", DOWNLOAD_EXEC_REASON]);
		}
		found.push(...checkEvaluatedLiterals(word.raw, cwd, depth));
	}

	const name = cmdletName(first.value);
	const args = wordsList.slice(1);

	if (piped && prevFetch && (name === "foreach-object" || name === "%")) {
		if (args.some((a) => !a.quoted && /\b(?:iex|invoke-expression)\b/i.test(a.value))) {
			found.push(["deny", DOWNLOAD_EXEC_REASON]);
		}
	}

	if (DESTRUCTIVE_CMDS.has(name)) found.push(["deny", `PowerShell destrutivo: ${first.value}`]);
	if (REMOVE_CMDS.has(name)) found.push(...checkRemoveItem(name, args));
	if (ELEVATE_CMDS.has(name) && hasRunAsVerb(args)) {
		found.push(["ask", "Start-Process com elevação (-Verb RunAs)"]);
	}
	if (name === "set-executionpolicy") {
		found.push(["ask", "Set-ExecutionPolicy altera política de execução"]);
	}
	if (
		STOP_PROCESS_CMDS.has(name) &&
		args.some((a) => {
			const p = parseParam(a);
			return p !== undefined && isParamPrefix(p.name, "-force", 3) && isSwitchEnabled(p.attached);
		})
	) {
		found.push(["ask", "Stop-Process -Force"]);
	}

	if (READ_CMDS.has(name)) {
		for (const target of collectReadTargets(args, READ_NON_PATH_OPTS, false)) {
			if (isPsSecretPath(target, cwd)) found.push(["deny", `${SECRET_READ_REASON}: ${target}`]);
		}
	} else if (SELECT_STRING_CMDS.has(name)) {
		for (const target of collectReadTargets(args, SELECT_NON_PATH_OPTS, true)) {
			if (isPsSecretPath(target, cwd)) found.push(["deny", `${SECRET_READ_REASON}: ${target}`]);
		}
	} else if (name === "new-object" && args.some((a) => /(?:system\.)?io\.streamreader/i.test(a.value))) {
		for (const arg of args) {
			if (/(?:system\.)?io\.streamreader/i.test(arg.value) || parseParam(arg)) continue;
			for (const target of splitPathCandidate(arg)) {
				if (isPsSecretPath(target, cwd)) found.push(["deny", `${SECRET_READ_REASON}: ${target}`]);
			}
		}
	}

	if (EXEC_CMDS.has(name) && receivesDownload(args)) found.push(["deny", DOWNLOAD_EXEC_REASON]);

	if (IEX_CMDS.has(name)) {
		found.push(["ask", "Invoke-Expression executa código dinâmico"]);
		for (const arg of args) {
			const param = parseParam(arg);
			if (param) {
				if (isParamPrefix(param.name, "-command", 2) && param.attached !== undefined) {
					found.push(...checkPs(stripQuotes(param.attached), cwd, depth + 1));
				}
			} else if (arg.quoted) {
				found.push(...checkPs(arg.value, cwd, depth + 1));
			} else if (QUOTED_GROUP_RE.test(arg.value)) {
				// `iex('code')`: the string inside the parentheses is the code.
				found.push(...checkPs(stripQuotes(arg.value), cwd, depth + 1));
			}
		}
	}

	found.push(...checkShellOptions(name, args, cwd, depth));
	return [found, hasFetch];
}

/** The directory after a `Set-Location`/`cd` segment, so the next segment reads `.\id_rsa` where the command went. */
function directoryAfter(segment: PsWord[], cwd: string): string {
	const [head, ...args] = segment;
	if (head === undefined || !CD_CMDS.has(cmdletName(head.value))) return cwd;
	let target: string | undefined;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === undefined) break;
		const param = parseParam(arg);
		if (param === undefined) target ??= arg.value;
		else if (isPathParam(param.name)) {
			target = param.attached ?? args[i + 1]?.value;
			if (param.attached === undefined) i++;
		}
	}
	return (target === undefined ? undefined : directoryTarget(target, cwd)) ?? cwd;
}

function checkPs(cmd: string, cwd: string, depth: number): Finding[] {
	if (depth > HARD_DEPTH) return [DEEP_ASK];
	const found: Finding[] = depth > MAX_DEPTH ? [DEEP_ASK] : [];
	const { tokens, inners } = tokenizePs(cmd);
	for (const inner of inners) found.push(...checkPs(inner, cwd, depth + 1));
	const fetchedVars = new Set<string>();
	let prevFetch = false;
	let dir = cwd;
	for (const [seg, piped] of splitPsSegments(tokens)) {
		if (!piped) prevFetch = false;
		const [segFindings, segFetched] = checkPsSegment(seg, piped, prevFetch, fetchedVars, dir, depth);
		found.push(...segFindings);
		if (segFetched) prevFetch = true;
		dir = directoryAfter(seg, dir);
	}
	return found;
}

/**
 * Findings of a PowerShell command: baseline Bash rules combined with PowerShell-specific rules. A second Bash pass
 * runs without the `.exe` suffixes: Windows runs `rm.exe`, `git.exe` and `bash.exe` as `rm`, `git` and `bash`.
 */
export function checkPowerShell(cmd: string, cwd = ""): Finding[] {
	const baseline = checkBash(cmd, cwd);
	if (cmd.length > MAX_CMD) return baseline;
	const withoutExe = cmd.replace(EXE_SUFFIX_RE, "");
	return [...baseline, ...(withoutExe === cmd ? [] : checkBash(withoutExe, cwd)), ...checkPs(cmd, cwd, 0)];
}
