const HIDDEN = "(your details)";
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/**
 * Takes the person's details out of a line of the page: the whole line goes where it holds one, or a word of one,
 * however the shop spaces or capitalises it. A page that writes them backwards gets past it.
 */
export function hideDetails(line: string, details: readonly string[]): string {
	const words = details.flatMap((detail) => [detail, ...detail.split(/[\s@,]+/)]).map(plain);
	const line_ = plain(line);
	return words.some((word) => word.length > 2 && line_.includes(word)) ? HIDDEN : line;
}
