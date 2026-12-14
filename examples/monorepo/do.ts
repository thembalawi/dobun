/** Workspace-root tasks. Run `dun build` here to fan out to every member. */

import { defineTasks } from "@mbalawi/dun";

export default defineTasks(
	{
		"fmt:check": {
			desc: "Repo-wide format check",
			readonly: true,
			run: "bunx --bun biome check .",
		},
	},
	{
		// Defaults merged into every member's task of that name. A member with
		// no `build` of its own is unaffected; one with a `build` builds its
		// workspace dependencies first (`^build`).
		members: {
			build: {
				deps: [
					"^build",
				],
			},
		},
	},
);
