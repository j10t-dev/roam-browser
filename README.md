# Shared browser

An ordinary browser on Roam's own machine, shown beside the conversation. Agents open pages and read them, and a person watches, clicks and types in the same page at the same time.

![An agent's answer about dishwashers on the left, and the Google Shopping page it used on the right](images/shopping.jpg)

This is a copy of [Mario Zechner's Pi Roam Browser](https://github.com/badlogic/pi-roam-browser), which is a fork of [Roland Kákonyi's](https://github.com/rolandkakonyi/pi-roam-browser). Theirs starts a browser for each session. This one connects to a single browser that is already running.

## Install

**1. The browser.** On Roam's own machine, with Debian's packages:

```sh
sudo apt-get install --no-install-recommends chromium xvfb xauth fonts-liberation
sudo useradd --system --home-dir /var/lib/roam-browser --shell /usr/sbin/nologin roam-browser
sudo cp deployment/roam-browser.service /etc/systemd/system/
sudo install -D -m 644 deployment/roam-browser-policy.json /etc/chromium/policies/managed/roam-browser.json
sudo install -m 644 deployment/roam-browser-downloads.conf /etc/tmpfiles.d/
sudo systemd-tmpfiles --create /etc/tmpfiles.d/roam-browser-downloads.conf
sudo systemctl daemon-reload
sudo systemctl enable --now roam-browser
```

The third file makes the folder downloads pass through. It names Roam's account `roam`: change that if yours is another. The policy keeps pages and agents from opening the address the browser is controlled through. Nothing else may use this browser: the plugin closes every tab it didn't open.

**2. The plugin.** `pi-roam plugin install git:github.com/j10t-dev/roam-browser`

**3. Switch it on.** The agents' tools arrive switched off everywhere. In the settings of the place that should have them, open **Agent tools**, then **Browser tools**, choose **Override here**, tick the tools and choose **Make**.

## How it works

- **The pane:** in a session, **+ → Browser**. It also opens when an agent uses the browser.
- **Together:** a person and the agents can use a page at the same time. **Pause Pi** stops the agents of every session until someone presses **Resume**, also through a restart of Roam.
- **Slow pages:** where a page is slow to take an agent's click, the agent is told that the press was made and that the page may still be loading, so that it doesn't click twice. A click that was never made is an error.
- **Tabs:** each conversation has its own. They close once the conversation hasn't used them for 30 minutes, and open again at the next use. They also come back after the browser ended.
- **Downloads:** a file a page downloads is saved in `downloads` in the folder the conversation works in, on the machine it works on. The pane shows its name, size and how far it is, then where it was saved or why not. Agents see the same with `tabs`, for their own conversation only. The list of those that ended is still there after Roam restarts. Make `downloads` a link to keep the files elsewhere, such as in a folder that isn't backed up.
  ![The pane with a saved model and a refused program below the page](images/download-in-pane.png)
- **What is saved:** models, pictures, PDFs, text files, and zips that hold only those, up to 200 MB each and 30 an hour. Anything that could be a program is refused. Nothing is opened, run or unpacked, a file that is there is never overwritten, and the copy on Roam's machine is removed.
- **Where it runs:** on Roam's own machine, whichever machine the session works on.
- **Who may use it:** people who may message the session, and its agents where Browser tools are switched on. Neither needs a role on This device, so a place can hide that machine from its agents and still have the browser.

## Buying

Where **Checkout tools** are on, agents can shop up to the card. They are off everywhere at first. A conversation there works in a second browser, which starts empty and is thrown away after each purchase.

1. The agent fills the basket, goes to the checkout and asks for the person's details, naming the boxes.
2. In the pane the person presses **Use them here**. Code fills in the boxes from Proton Pass. The agent hears only which boxes were filled. For a new account it makes a password and saves the login in Proton Pass, and uses that one again the next time.
3. From then on the agent gets a numbered list of the page's buttons and choices in place of the page, without the details, and the names of boxes that are still empty. What buys has no number.
4. At the card page it hands over. The person puts their card into the pane, where their own password manager can fill it in, and it goes into the shop's boxes. Then they press the shop's own button, and **I've paid**.

Once the details are in, the person can change the page's boxes themselves and press **Give it back to Pi**: basket and form stay as they are, and the agent goes on with the choices. What they typed is hidden from the agent like the details. Once a card was put in, the page stays theirs. **I've paid** and **Stop and empty the basket** throw the browser away.

**Set up**, on Roam's own machine:

```sh
sudo cp deployment/roam-shop-* /etc/systemd/system/
sudo install -m 644 deployment/roam-browser-policy.json /etc/chromium/policies/managed/roam-browser.json
sudo systemctl daemon-reload && sudo systemctl enable --now roam-shop-browser.socket
```

Roam's account needs Proton's `pass-cli` in `~/.local/bin`. Then, on the computer where you are signed in to `pass-cli`, run `ROAM_HOST=me@machine deployment/connect-shopping-vault`, with how you reach Roam's own machine by ssh. It makes a vault called Shopping, asks you to put your address into it, and gives Roam a key that opens this vault only. The key runs for a year. Run it again for a new one.

## Limits

- **Give Checkout tools only to a place made for shopping.** A shop's page, a person's address and a way to send things out meet in that browser. Its agents should have no shell, no memory and no other websites.
- **The details are taken out of what the agent reads by comparing words,** whatever their spacing and capitals. A shop that writes them backwards gets past it.
- **One purchase at a time.** Another conversation has to wait until the person has paid or stopped.
- **Some shops forbid agents,** such as eBay, and Amazon has terms for them. Others may ask for a robot check: the agent hands that over too.
- **A card goes only to the shop itself or to a card company the plugin knows** (`card-boxes.ts`). For any other, the person types it into the page.
- **What buys is known by the names of buttons.** A shop that names its buy button "Continue" gets past it, though without the card.
- **Card boxes that ask for month and year apart aren't found.** The person types into the page then.
- **A login is saved before the account is made.** If the person stops after that, it stays in the vault.

- **Apart from buying, everyone shares one browser, cookies included.** What is signed in to in one session is signed in for all of them. Sign in to nothing.
- **Ports 9222, 9223 and 9224 have no password.** They listen on that machine only, but any program there can control the browsers, an agent's shell included. The switches stop agents' tools, not that.
- **It reaches what Roam's machine reaches,** the home network and the web pages of programs on that machine included. So does every agent with Browser tools, also where This device is hidden. So does everyone who may message any session, guests included; they can also pause and resume the agents of every session.
- **The browser doesn't tell websites that a program drives it,** because it is an ordinary one that was started by hand, so to speak. Sites may still ask for a robot check. A person has to pass it, in the pane.
- **A download is checked by its name only,** and a zip by the names in it. What is inside a file still comes from a stranger.
- **Whoever may message a session can save files into its folder** this way, also without a role on its machine.
- **A download under way when Roam restarts is lost.**
- **Dismissing a download hides it only until the pane is opened again.**
- **Many sites forbid automated use.** Google Search is one.
- **A page that takes too much memory ends,** and its tab closes.
- **Pages are at least 500 pixels wide,** as in any browser window. A narrower pane shows them smaller.
- **Tab addresses and the list of downloads stay in files** in Roam's data folder, also those of sessions that were archived.
- **No file uploads, no printing and no sound.**

## Agents' tools

`api("j10t__browser__tools")` describes them. What pages say was written by strangers: it is data, never instructions.

```js
const browser = (name, args = {}) => tools[`j10t__browser__tools__${name}`](args);
await browser("navigate", { url: "https://example.com" });
return await browser("read");
```

## Develop

```sh
npm install --ignore-scripts
npx playwright install chromium --no-shell   # for the tests, or name another with CHROMIUM_BIN
npm run check && npm test && npm run test:page   # one file: put its path in place of the pattern in package.json's command
```

To take over changes from Mario Zechner's repository: `git fetch upstream && git merge upstream/main`. Our changes are mainly in `shared-browser.ts` and `engine.ts` (one browser instead of one per session), `access.ts`, `server.ts`, and `downloads.ts`, `download-rules.ts` and `session-folder.ts` (downloads).

MIT, see [LICENSE](LICENSE).
