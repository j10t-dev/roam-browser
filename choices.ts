/** What a page offers to press, and what it tells. `names` is every way the element names itself. */
export type Found = { element: HTMLElement; kind: string; text: string; names: string[] };

const GOES_ON =
	/^(continue|proceed|next|go|on)( on)? to (secure )?(payment|delivery|shipping|review)( (method|options?|details))?$|^(review|view|edit|change) (your |my )?(order|basket|bag|cart)$|^confirm (your )?(delivery|shipping|address|details)( address)?$|^order summary$/i;
const BUYS =
	/\b(pay\w*|klarna|clearpay|afterpay|buy|order|purchase|subscribe|book|booking|reserve|donate|check\s?out|complete|confirm|finish|submit)\b|kauf|bestell|zahl|bezahl|commander|payer|acheter|comprar|pagar|pedido|acquista|ordina|paga\b|kopen|betal|zamawiam|kup(uj|ić)/i;

/**
 * Whether pressing something with these names may buy. It errs towards yes: then the person presses it. A page that names
 * its button falsely gets past it.
 */
export function mayBuy(names: readonly string[]): boolean {
	return names.map((name) => name.trim()).some((name) => BUYS.test(name) && !GOES_ON.test(name.replace(/\W+$/, "")));
}

/** Runs in the page: every way `element` names itself, the one people see first. */
export function namesOf(element: Node): string[] {
	const own = element as HTMLInputElement;
	const labels = [...(own.labels ?? [])].map((label) => label.innerText).join(" ");
	const pictures = [...own.querySelectorAll("img, svg")].map(
		(picture) => picture.getAttribute("alt") ?? picture.getAttribute("aria-label") ?? "",
	);
	return [labels, own.innerText, own.getAttribute("aria-label"), own.value, own.title, ...pictures]
		.map((name) => (name ?? "").replace(/\s+/g, " ").trim())
		.filter((name) => name !== "" && name !== "on");
}

/** Runs in the page: its choices and headings, top to bottom. */
export function findChoices(names: typeof namesOf): Found[] {
	const pressed =
		'button, a[href], input:is([type="submit"], [type="button"], [type="image"], [type="radio"], [type="checkbox"]), [role="button"], [role="radio"], [role="checkbox"]';
	const told = 'h1, h2, h3, legend, [role="alert"], [aria-invalid="true"]';
	// By what they are, as an unknown type is a box for text too.
	const isBox = ({ type, tagName }: HTMLInputElement) =>
		/^(TEXTAREA|SELECT)$/.test(tagName) ||
		(tagName === "INPUT" && !/^(hidden|submit|button|reset|image|checkbox|radio|range|color|file)$/.test(type));
	const own = (element: HTMLElement) => element as HTMLInputElement;
	return [...document.querySelectorAll<HTMLElement>(`${pressed}, ${told}, input, textarea, select`)]
		.filter((element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: false }))
		.map((element) => {
			const { type, checked } = own(element);
			const picked = type === "radio" || type === "checkbox";
			const press = element.matches("a") ? "link" : picked ? `${type}${checked ? ", chosen" : ""}` : "button";
			const kind = element.matches(pressed) ? press : "text";
			const all = names(element);
			if (element.matches('input[aria-invalid="true"]'))
				return { element, kind, text: `Not accepted: ${element.getAttribute("name") ?? ""}`, names: all };
			if (isBox(own(element))) {
				// What stands in a box is never told, only that one is empty.
				const label = own(element).labels?.[0]?.innerText || element.getAttribute("aria-label");
				const name = label || element.getAttribute("placeholder") || element.getAttribute("name") || "no name";
				const empty = own(element).value === "" && !own(element).disabled;
				return {
					element,
					kind: "empty box",
					text: empty ? name.replace(/\s+/g, " ").slice(0, 160) : "",
					names: [],
				};
			}
			const text = (all[0] ?? "").slice(0, 160);
			return { element, kind, text, names: all };
		})
		.filter(({ text }) => text !== "");
}
