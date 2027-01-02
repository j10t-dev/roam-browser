## [0.3.1]

### Changed

- One call of an agent takes two minutes at most.

### Fixed

- One page that doesn't answer no longer keeps the panes of other conversations at "Waiting for page…".
- Going to another tab and back within a second no longer leaves "Waiting for page…" on a page where nothing moves.
- A pane that was hidden shows the page as it is now, not the picture from before.
- An agent's call ends at once when someone pauses or stops the agent, also in a page that hangs. Such a page no longer holds up the list of tabs or **Resume**.
- **Pause Pi** holds through a restart or an update, and for the browser for shopping too.
- Tabs keep their address where their site is down, and where Roam restarts while they are opened again.
- In the browser for shopping, an agent's page could open where nobody saw it.

## [0.3.0]

### Added

- Agents can shop up to the card, in a browser of their own that is thrown away after each purchase. They never see the person's details, which come from Proton Pass, and never buy: the person puts in their card and presses the shop's button. Off everywhere until Checkout tools are switched on.

### Fixed

- A page that couldn't be shown because its video hung at the start stayed that way. It is tried again in a way that can work.
- A page in the browser could reach the address the browser is controlled through by writing it in another form (IPv6). Install `deployment/roam-browser-policy.json` again.

## [0.2.0]

### Added

- Downloads: a file a page downloads is saved in the folder the conversation works in. The pane and `tabs` say how far it is, where it was saved, or why not, and the ones that ended are still listed after a restart. The browser needs a folder for it: see "Install" in the README.

### Fixed

- A click on a page that is slow to take it is no longer reported to the agent as failed. The answer says that the press was made and that the page may still be loading.
- An update no longer keeps the previous version in memory for some seconds.
- The browser works in sessions where This device is hidden. An agent needs Browser tools switched on at its session, a person permission to message it; neither needs a role on This device any more.
- The server itself refuses an agent a tool that is switched off. Before, only the agent's side checked.

## [0.1.0]

### Changed

- A copy of badlogic/pi-roam-browser at f040fe8 that connects to one browser, already running on Roam's own machine, instead of starting one for each session.
- The agents' tools arrive switched off.

### Removed

- Browsers on other machines, the Chromium installer, and file uploads and downloads.
