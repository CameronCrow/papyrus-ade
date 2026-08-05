import { z } from "zod";
import { execWithShellEnv } from "./shell-env";

/**
 * GitHub repo picker (issue #48) — lets the New Agent modal's "Pick from
 * GitHub" repo mode list the user's repos instead of requiring a
 * hand-pasted clone URL. Rides entirely on the host `gh` CLI's existing
 * auth (same pattern as the PR-status fetcher in
 * apps/desktop/src/lib/trpc/routers/workspaces/utils/github/github.ts) —
 * no OAuth flow, no PAT storage.
 */

const GHRepoListItemSchema = z.object({
	nameWithOwner: z.string(),
	url: z.string(),
	description: z.string().nullable(),
	updatedAt: z.string(),
});

export type GitHubRepoListItem = z.infer<typeof GHRepoListItemSchema>;

// REST /user/repos item shape (only the fields the picker needs).
const GHApiRepoSchema = z.object({
	full_name: z.string(),
	html_url: z.string(),
	description: z.string().nullable(),
	updated_at: z.string(),
});

export interface ListGitHubReposResult {
	repos: GitHubRepoListItem[];
	authenticated: boolean;
}

const REPO_LIST_LIMIT = 200;

/**
 * Lists the authenticated user's GitHub repos — personal AND org/collaborator
 * repos — via the REST `/user/repos` endpoint (`gh repo list` only returns
 * repos the user owns, which hides organization repos; see the affiliation
 * param). `--paginate --slurp` yields a JSON array of pages. Never throws —
 * `gh` missing, not authenticated, or any other failure (network, malformed
 * output) all degrade to `{ repos: [], authenticated: false }` so callers can
 * render a "run `gh auth login`" hint instead of erroring.
 */
export async function listGitHubRepos(): Promise<ListGitHubReposResult> {
	try {
		const { stdout } = await execWithShellEnv("gh", [
			"api",
			"--paginate",
			"--slurp",
			"user/repos?affiliation=owner,collaborator,organization_member&sort=updated&per_page=100",
		]);

		const raw: unknown = JSON.parse(stdout);
		if (!Array.isArray(raw)) {
			return { repos: [], authenticated: false };
		}

		const repos: GitHubRepoListItem[] = [];
		for (const page of raw) {
			if (!Array.isArray(page)) continue;
			for (const item of page) {
				const result = GHApiRepoSchema.safeParse(item);
				if (result.success) {
					repos.push({
						nameWithOwner: result.data.full_name,
						url: result.data.html_url,
						description: result.data.description,
						updatedAt: result.data.updated_at,
					});
				}
			}
		}

		return { repos: repos.slice(0, REPO_LIST_LIMIT), authenticated: true };
	} catch {
		// `gh api --slurp` needs a reasonably recent gh; fall back to the
		// owner-only listing rather than losing the picker entirely.
		return listOwnedGitHubRepos();
	}
}

async function listOwnedGitHubRepos(): Promise<ListGitHubReposResult> {
	try {
		const { stdout } = await execWithShellEnv("gh", [
			"repo",
			"list",
			"--json",
			"nameWithOwner,url,description,updatedAt",
			"--limit",
			String(REPO_LIST_LIMIT),
		]);

		const raw: unknown = JSON.parse(stdout);
		if (!Array.isArray(raw)) {
			return { repos: [], authenticated: false };
		}

		const repos: GitHubRepoListItem[] = [];
		for (const item of raw) {
			const result = GHRepoListItemSchema.safeParse(item);
			if (result.success) {
				repos.push(result.data);
			}
		}

		return { repos, authenticated: true };
	} catch {
		// gh not installed, not authenticated, or any other error — treat all
		// the same: an empty, unauthenticated result rather than throwing.
		return { repos: [], authenticated: false };
	}
}
