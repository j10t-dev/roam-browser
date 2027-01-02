const HIDDEN = "(your details)";
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** The end of a phone number, which is the same with and without its country's code. */
const PHONE_END = 9;

/**
 * Takes the person's details out of a line of the page: the whole line goes where it holds one, or a word of one,
 * however the shop spaces or capitalises it. A page that writes them backwards gets past it.
 */
export function hideDetails(line: string, details: readonly string[]): string {
	const words = details.flatMap((detail) => [detail, ...detail.split(/[\s@,]+/)]).map(plain);
	const phones = details.map((detail) => detail.replace(/\D/g, "")).filter((digits) => digits.length >= PHONE_END);
	const shown = plain(line);
	const digits = line.replace(/\D/g, "");
	const holds =
		words.some((word) => word.length > 2 && shown.includes(word)) ||
		phones.some((phone) => digits.includes(phone.slice(-PHONE_END)));
	return holds ? HIDDEN : line;
}
