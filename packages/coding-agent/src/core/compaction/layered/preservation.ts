// Rules added to the compaction prompt under experimental.layeredCompaction, so successive summaries do not decay: the
// state is dated to the checkpoint (finished work is not redone), open objectives are carried forward, and literal
// references survive. They ride the existing "Additional focus" slot of compact().

export const PRESERVATION_RULES = [
	'Start the summary with "TASK AS OF THIS BLOCK:" and one line on where the work stands at this checkpoint; everything after it describes the past, so finished items are never redone.',
	'End it with "Open objectives:" listing every objective not finished yet, carried over from the previous summary unless it was completed, each naming the file or message it refers to.',
	"Copy file:line references, commands and error messages verbatim; never paraphrase them.",
	"The summarized messages are archived in full: when the summary leaves out something long (a stack trace, a diff, test output), say so in one line, so it can be found with the compaction_archive tool.",
].join("\n");

/** The custom instructions for compact(), with the preservation rules appended. */
export function withPreservationRules(customInstructions: string | undefined): string {
	return customInstructions ? `${customInstructions}\n\n${PRESERVATION_RULES}` : PRESERVATION_RULES;
}
