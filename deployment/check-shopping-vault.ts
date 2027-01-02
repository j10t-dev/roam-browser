// Runs on Roam's machine right after pass-vault.ts, with the new key. It says which details are there, never what they are.
{
	const folder = `${process.env.HOME}/.config/roam-shopping`;
	const connection = { command: `${process.env.HOME}/.local/bin/pass-cli`, folder };
	try {
		const vaults = await vaultsOpenTo(connection);
		if (vaults.length !== 1 || vaults[0] !== VAULT)
			throw new Error(`The key opens ${vaults.length} vaults. It may only open ${VAULT}.`);
		const vault = shoppingVault(connection);
		const details = Object.entries(await vault.read());
		const needed = ["fullName", "email", "street", "city", "postcode"];
		const missing = details.filter(([name, value]) => needed.includes(name) && !value).map(([name]) => name);
		if (missing.length > 0) throw new Error(`Your identity in ${VAULT} lacks: ${missing.join(", ")}.`);
		await vault.keepLogin({
			shop: "https://roam-check.invalid",
			email: "check@roam-check.invalid",
			password: "only-a-check",
		});
		await trashLogin(connection, "roam-check.invalid");
		const there = details.filter(([, value]) => value).map(([name]) => name);
		console.log(`It opens ${VAULT} only. Found: ${there.join(", ")}. A login could be saved.`);
	} catch (error) {
		console.error(error instanceof Error ? error.message : "Something failed.");
		process.exitCode = 1;
	}
}
