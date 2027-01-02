import { useState } from "react";
import styles from "./pane.module.css";
import type { CheckoutView, Command, Reply } from "./protocol.ts";

type CheckoutCardProps = {
	checkout: CheckoutView;
	act: (command: Command) => Promise<Reply | undefined>;
	/** Sends the agent a message in the person's name. */
	tell: (text: string) => Promise<void>;
};

/** What a purchase needs from the person now. It stands in Roam's own page, so no shop can read, cover or copy it. */
export function CheckoutCard({ checkout, act, tell }: CheckoutCardProps) {
	const { id } = checkout;
	const [busy, setBusy] = useState(false);
	const [cardIn, setCardIn] = useState(false);
	async function press(command: Command) {
		setBusy(true);
		try {
			const reply = await act(command);
			if (typeof reply?.result === "string") await tell(reply.result);
			return reply !== undefined;
		} finally {
			setBusy(false);
		}
	}
	const button = (text: string, command: Command, primary = false) => (
		<button
			type="button"
			disabled={busy}
			className={primary ? styles.primary : undefined}
			onClick={() => press(command)}
		>
			{text}
		</button>
	);
	switch (checkout.at) {
		case "asking":
			return (
				<section className={styles.checkout} aria-label="Waiting for you">
					<h2>Use your details at {checkout.shop}?</h2>
					<p>It fills in: {checkout.asks}. Pi doesn't see them, and buys nothing.</p>
					<div className={styles.choices}>
						{button("Use them here", { action: "allow", id }, true)}
						{button("Don't", { action: "refuse", id })}
					</div>
				</section>
			);
		case "filled":
			return (
				<section className={styles.checkout} aria-label="Your details are in">
					<p>Your details are in. Pi sees only this page's choices. You can change what is in its boxes below.</p>
					<div className={styles.choices}>
						{button("Give it back to Pi", { action: "give_back", id })}
						{button("Stop and empty the basket", { action: "stop", id })}
					</div>
				</section>
			);
		case "checking":
			return (
				<section className={styles.checkout} aria-label="Waiting for you">
					<h2>Waiting for you</h2>
					<p>
						{checkout.shop} wants to know that you're a person. Do its check below. Don't put in a card here: Pi
						gets this page back.
					</p>
					<div className={styles.choices}>
						{button("I've done it", { action: "checked", id }, true)}
						{button("Stop and empty the basket", { action: "stop", id })}
					</div>
				</section>
			);
		case "paying":
			return (
				<section className={styles.checkout} aria-label="Waiting for you">
					<h2>{cardIn ? "Now press the shop's own button to buy" : "Waiting for you"}</h2>
					<p>
						{cardIn
							? "Look through the order below first. Nothing is bought until you press it."
							: checkout.cardTo
								? `Put in your card. It goes to ${checkout.cardTo}, and Pi can't see it or this page. Nothing is bought yet.`
								: "Pay in the page below. Pi can't see it. Card boxes come up here if Roam knows who takes the card."}
					</p>
					{!cardIn && checkout.cardTo && (
						<form
							className={styles.card}
							onSubmit={async (event) => {
								event.preventDefault();
								const form = event.currentTarget;
								const data = new window.FormData(form);
								const text = (name: string) => String(data.get(name));
								const done = await press({
									action: "card",
									id,
									to: checkout.cardTo ?? "",
									number: text("number"),
									expiry: text("expiry"),
									code: text("code"),
								});
								if (!done) return;
								form.reset();
								setCardIn(true);
							}}
						>
							<label>
								Card number
								<input name="number" autoComplete="cc-number" inputMode="numeric" required maxLength={30} />
							</label>
							<label>
								Expiry
								<input
									name="expiry"
									autoComplete="cc-exp"
									inputMode="numeric"
									placeholder="MM/YY"
									required
									maxLength={10}
								/>
							</label>
							<label>
								Code
								<input name="code" autoComplete="cc-csc" inputMode="numeric" required maxLength={6} />
							</label>
							<button type="submit" className={styles.primary} disabled={busy}>
								Put it in
							</button>
						</form>
					)}
					<div className={styles.choices}>
						{button("I've paid", { action: "paid", id }, cardIn)}
						{button("Give it back to Pi", { action: "give_back", id })}
						{button("Stop and empty the basket", { action: "stop", id })}
					</div>
				</section>
			);
	}
}
