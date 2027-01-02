import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mayBuy } from "../choices.ts";
import { hideDetails } from "../hidden-details.ts";

describe("what may buy", () => {
	for (const names of [
		["Place order"],
		["Pay £16.00"],
		["Buy now"],
		["Complete checkout"],
		["Confirm and continue"],
		["Confirm booking"],
		["Check out now"],
		["PayPal"],
		["Jetzt kaufen"],
		["Zahlungspflichtig bestellen"],
		["Continue", "Buy now"],
		["Continue to payment and place order"],
		["Submit"],
	])
		it(`GIVEN a button named ${names.join(" and ")} WHEN the agent's choices are listed THEN it is the person's`, () => {
			assert.equal(mayBuy(names), true);
		});
	for (const name of [
		"Continue",
		"Continue to payment",
		"Proceed to delivery options",
		"Standard delivery, £3.50",
		"Card",
		"Review order",
		"Confirm address",
		"Back to basket",
	])
		it(`GIVEN ${name} WHEN the agent's choices are listed THEN it may press it`, () => {
			assert.equal(mayBuy([name]), false);
		});
});

describe("hiding the details", () => {
	const details = ["Robin Example", "12 Madeup Lane", "AB99 9ZZ", "07700 900123"];
	for (const line of ["Deliver to ROBIN", "ab999zz", "Call +44 7700 900123", "12  madeup lane"])
		it(`GIVEN the line ${line} WHEN the agent reads it THEN it is taken out`, () => {
			assert.equal(hideDetails(line, details), "(your details)");
		});
	it("GIVEN a line without them WHEN the agent reads it THEN it stays", () => {
		assert.equal(hideDetails("Arrives Monday, £3.50", details), "Arrives Monday, £3.50");
	});
});
