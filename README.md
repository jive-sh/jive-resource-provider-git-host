# jive-resource-provider-git-host

The Jive resource provider for git hosts. It defines what every git host looks like to Jive: its resource types
(organizations, the repositories in them and their pull requests), the fields each one takes and returns, the permissions a grant can give
on it, and the functions a connector exposes for it. A connector for a real system, such as `jive-connector-github`,
implements it, so an organization's workflows reach every git host the same way, and the Jive app shows the same names
for these resources on every git host connector's page. It also ships a typed client a workflow step calls
([Workflow steps](#workflow-steps)).

This package extends [`jive-abstract-resource-provider`](https://www.npmjs.com/package/jive-abstract-resource-provider),
which provides `defineResourceProvider`, `defineResourceType`, `segmentedId`, and the `jive-resource-provider` CLI.
Signing in, the gate that checks every call, and `defineConnector` belong to
[`jive-abstract-connector`](https://github.com/jive-sh/jive-abstract-connector).

## Resource types

| Type | Label | Module | Is | Permissions |
| --- | --- | --- | --- | --- |
| `organization` | Organizations | `organizations` | An organization on the host that owns repositories | `read` (get, list), `administer` (create, update, remove), `write-source` (`sourceToken`, `revokeToken`) |
| `repository` | Repositories | `repositories` | A git repository, created with its default branch protected | `read` (get, list, `archiveLink`, `checkRuns`, `ciArtifacts`, `ciArtifactLink`, `compareCommits`, `defaultBranchHead`, `sourceWriteAccess`, `pullRequestConversation`, `accountPermission`), `provision` (create), `administer` (update, remove), `write-source` (`dispatchLockPreparation`, `commitSource`), `comment` (`replyToPullRequest`, `editPullRequestComment`, `reactToPullRequestComment`) |
| `pullRequest` | Pull requests | `pullRequests` | A proposal to merge one branch of a repository into another | `read` (get, list, `files`), `write-source` (create, update, remove), `comment` (`comment`), `merge` (`merge`) |

An organization's id is its name. A repository's id is `<organization>/<name>`. The first part identifies the owner.
Access to the repository requires permission on the repository itself.

A repository is created with force pushes to and deletion of its default branch refused,
administrators included; where the host's plan can't do that, `create` refuses the repository rather than answering it
ready. `update` can rename a repository or make it public, so it needs `administer`, which a deploy job is never given.

A repository also reports `immutableId` and `ownerImmutableId`, the host's lasting IDs for the repository and its
current owner. Deploy authorization can bind both IDs to the selected repository so a transfer invalidates the binding.

A repository's `write-source` grants are pinned to its `immutableId` (`pinnedPermissions: ["write-source"]`, 0.5.0). When an
organization binds a workflow's repository, its deploy reads that id from the connector, and the workflow platform pins the
`write-source` grant to it: a commit then reaches only that repository, never another later given its name. The `read`
grant stays on the name, so a read that passes no `pin` keeps working.

Every resource type also declares `permissionCapabilities` (0.9.0): concise, plain-English bullet points for each
permission describing the actions it grants, published in the provider manifest for grant review and inspection.

A connector that supports pipeline deployment declares `GitHostPipelineIdentity`. This describes its trusted OIDC
issuer, public signing-key URL and signed claim names. The consumer selects the descriptor from the installed
connector before verifying a token.

### Signed commits

To require verified commit signatures on pushes, set `requireSignedCommits: true` in the repository's `spec` when
you create it. The field accepts a boolean. Omit it to use the connector's default.

For an existing repository, call `repositories.update({ id, changes: { requireSignedCommits: true } })` with
`administer` permission. As with `protected`, you can enable the requirement or leave it unchanged. You cannot
disable it through `update`.

On read, `resource.requireSignedCommits` reports whether the host requires verified signatures. Older connectors
may omit the field. In that case the policy is unknown, and `gitHostClient(resources, name).get()` also omits it.

### Repository events

The `repository` resource type declares these typed events, and the two of [Pull request conversations](#pull-request-conversations):

- `pull_request.opened`: A pull request was opened against a repository.
- `pull_request.synchronize`: A pull request branch was updated with new commits.
- `push` (0.7.0): A branch of a repository moved: commits were pushed to it, or it was forced, made or deleted.

Both pull request events carry `{ repository, prNumber, title, author, baseBranch, headBranch, headSha, url, labels, draft }`
(`pullRequestEventPayload` / `PullRequestEventPayload`). `push` carries
`{ repository, branch, defaultBranch, before, after, forced, deleted }` (`pushEventPayload` / `PushEventPayload`): `before`
and `after` are full commit ids, all zeros before a branch was made and after it was deleted, and `defaultBranch` lets a
workflow follow only the repository's default branch. A push of tags moves no branch, so a connector emits no `push` for
it.

### A token for the organization's repositories

Some tools speak the host's own API with a token of their own, such as a dependency updater that clones every repository,
pushes branches and opens pull requests. A workflow step that runs one declares the organization with `write-source`,
and the organization running the workflow binds it:

- `sourceToken({ id })` answers `{ status: "issued", token, expiresAt, account: { login, email } }`: a token that reads and
  pushes source, and opens and updates pull requests and issues, in every repository the connection reaches in the
  organization, and nothing else. It expires at `expiresAt` (unix ms), at most an hour after it was issued. `account` is
  who the host says the token acts as, and the address the host attributes that account's commits to. A connection
  that can make no narrower credential than its own (on GitHub, a personal sign-in) answers `refused`; an organization
  the host doesn't have answers `missing`.
- `revokeToken({ id, accessToken })` revokes it at once, `{ status: "revoked" }`, also for one already expired or
  revoked. The holder calls it as soon as its work is done, however it ended. A connector refuses to revoke its
  connection's own credential.

`write-source` on an organization reaches the source of every repository in it, so it is its own permission: neither
`read` on the organization nor `write-source` on one repository gives it.

```ts
import { Redacted } from "effect";
import { gitHostOrganizationClient } from "jive-resource-provider-git-host";

const organization = gitHostOrganizationClient(yield* Resources.Resources, "organization");
const answer = yield* organization.sourceToken();
if (answer.status === "issued") {
  // answer.token is Redacted: printing it prints <redacted>. Redacted.value(answer.token) is the token itself.
  yield* organization.revokeToken(answer.token);
}
```

### Pull requests

A pull request's id is `<organization>/<repository>/<number>`, such as `acme/site/12`. An id can't hold `#`, so the
number is a third part. Grants on a pull request are their own: a grant on the repository `acme/site` reaches none of
its pull requests.

- `create({ spec: { organization, repository, head, base, title, body, draft } })` opens a pull request from the branch
  `head` of the repository into its branch `base`. It needs `write-source` on the repository's id as a pull request
  grant (`{ resourceType: "pullRequest", instance: "acme/site", permission: "write-source" }`), since the pull request
  has no id yet. When an open pull request from `head` into `base` already exists, `create` answers it `ready` as it
  is and changes nothing.
- `get({ id })` reads one, open or not. `list({ parent: { organization, repository, head } })` reads the repository's
  open pull requests, only those from the repository's own branch `head` when it is given. Listing needs `read` on `*`.
- `update({ id, changes: { title, body, state } })` changes its title or description, or closes (`"closed"`) or reopens
  (`"open"`) it. It never merges.
- `remove` refuses: a host never deletes a pull request. Close it with `update` instead.
- `files({ id })` reads every file changed by the pull request (`path`, `status`, `additions`, `deletions`, `changes`,
  `patch`, `previousPath`) along with the `headCommit` they belong to. It needs `read`. A pull request whose files
  change while they are read, or that exceeds the host's listing cap, is refused rather than answered partially.
- `comment({ id, body })` posts a conversation comment on the pull request (never on a plain issue) and answers
  `{ status: "commented", commentId, url }`, or `missing`. It needs `comment`, separate from `write-source` so an
  escalation or review step can comment without permission to edit or close pull requests.
- `merge({ id, expectedHeadCommit, method, commitTitle, commitMessage })` merges the pull request under repository
  policy only while its head is still `expectedHeadCommit` (40 lowercase hex digits), preventing TOCTOU races between CI
  verification and merge. It needs `merge`, separate from `write-source` and `comment`. It answers:
  - `{ status: "merged", commit }` with the merge commit SHA;
  - `{ status: "conflict", reason }` when the head commit moved or conflicts concurrently;
  - `{ status: "notMergeable", reason }` when repository policy, required checks, merge conflicts, draft state, closed
    state, or a disallowed merge method prevent merging;
  - `{ status: "missing" }` when the pull request or repository no longer exists.

A pull request returns a `state` of `open`, `closed` or `merged`, `headCommit` (the last head commit the host saw),
`author` (the opening account's login, or `null` when absent), and `labels` (label names attached to the pull request).
Read checks attached to that commit with `repositories.checkRuns({ id: "acme/site", ref: headCommit })` and a repository
`read` grant. Checks attached to a host-generated merge commit belong to that commit.

In a verified CI call, the organization supplies the calling repository as the grant holder.

```ts
const opened = await ctx.runAction(components.github.pullRequests.create, {
  connection,
  caller: { holder: "repository:1234", organization },
  spec: { organization: "acme", repository: "site", head: "fix-links", base: "main", title: "Fix links", body: "", draft: false },
});
// { status: "ready", resource: { id: "acme/site/12", number: 12, state: "open", headCommit: "f085c97…", url: "https://…", … } }
// { status: "refused", reason: "repository:1234 has no grant of \"write-source\" on the pullRequest \"acme/site\"" }
```

### Pull request conversations

A workflow that answers comments on every pull request of a repository declares the repository, since a binding names
one resource and a pull request binding would reach only that pull request. It needs `read`, and `comment` to post:

```ts
const resources = { repository: { provider: "git-host", type: "repository", permissions: ["read", "comment"] } };
```

- `pullRequestConversation({ number })` answers `{ status: "found", pullRequest, account, comments }`: the pull request's
  `number`, `title`, `body`, `state` and `url`; `account.login`, the account the connection acts as; and every
  conversation comment, oldest first, each with its `id`, `author` (a login, or null for an account the host no longer
  has), `body`, `createdAt`, `updatedAt`, `url`, `byConnection` (the connection's own account posted it), `key` (the key it
  was posted under, read only from the connection's own comments, null otherwise) and `reactions` (`{ reaction, by }`).
  Comments on lines of the diff are review threads and are not in it. More than 4,000 comments are refused, never answered
  in part. It needs `read`.
- `replyToPullRequest({ number, key, body })` posts once per `key`: when the connection already posted a comment on that
  pull request under `key`, it posts nothing and answers that comment, `alreadyPosted`; otherwise `posted`. A connector
  keeps nothing, so the key is written into the comment as a marker its readers don't see, and only comments the
  connection posted are read for it. It needs `comment`.
- `editPullRequestComment({ comment, body })` replaces the text of a comment the connection posted, keeping its key, and
  answers `edited`; any other comment is `notOwn` and stays as it is. It needs `comment`.
- `reactToPullRequestComment({ comment, reaction, on })` puts the connection's reaction on a comment, or takes it off;
  either twice changes nothing. `reaction` is one of the eight every git host has: `+1`, `-1`, `laugh`, `confused`,
  `heart`, `hooray`, `rocket`, `eyes`. It needs `comment`.
- `accountPermission({ login })` answers the account's role on the repository as the host says it is now: `administer`,
  `write` (it may push), `read`, or `none`. It needs `read`.

`comment` on a repository is separate from `write-source`: a step that answers comments can't push.

Two events say that something was said:

- `pull_request.comment.created`, `{ repository, prNumber, commentId, author, url }`, when a conversation comment is posted.
  A connector emits it from the host's webhook, with the event id `pull_request.comment.created:<commentId>`, so the same
  comment delivered twice is one event.
- `pull_request.comment.reacted`, `{ repository, prNumber, commentId, reaction, by }`, when an account reacts to a comment
  the connection posted with a key. A host that sends no webhook for reactions, as GitHub doesn't, emits it from
  `events.poll`, for such comments of the last 14 days, with the event id
  `pull_request.comment.reacted:<commentId>:<the host's id of the reaction>`.

`gitHostClient(resources, name)` has `pullRequestConversation(number)`, `replyToPullRequest({ number, key, body })`,
`editPullRequestComment({ comment, body })`, `reactToPullRequestComment({ comment, reaction, on })` and
`accountPermission(login)`. It reads each null as `Option.none()` (`maybeBody`, `maybeAuthor`, `maybeKey`, `maybeBy`).

### Check runs

To read check runs, a workflow declares a named `git-host` resource of type `repository` with `read` permission.
For example, the workflow's Jive organization can bind the name `source` to `acme/site` on its own GitHub connector.

For a direct call on behalf of a CI job, the Jive organization verifies the job and passes the calling repository
as the grant holder. Here `repository:1234` needs `read` on `acme/site` to get check runs for a branch, tag or
whole commit hash.

```ts
const answer = await ctx.runAction(components.github.repositories.checkRuns, {
  connection,
  caller: { holder: "repository:1234", organization },
  id: "acme/site",
  ref: "f085c979c0f1c2f4fabed816cc5bf7538db2da75",
});
// { status: "found", runs: [{ name: "build", status: "completed", conclusion: "success", title: null, summary: null }] }
// { status: "missing" }: no such repository or commit, or a pinned repository that no longer matches the pin
// { status: "refused", reason: "repository:1234 has no grant of \"read\" on the repository \"acme/site\"" }
```

Each run has its `name`, the host's own words for its `status` and its `conclusion` (null until it completes), and the
`title` and `summary` of its result where the run gives them. A connector reads every page of the host's listing, so
`runs` always holds every check run the host lists for the ref, never some of them. A listing that changes while it is
read is refused, and the caller asks again.

It needs `read` on the repository, as `archiveLink` does. Either grant works:

- `read` on the repository's id, which permits whichever repository has that name when the call is made;
- `read` pinned to the repository's immutable id. The call then passes `pin: { repositoryImmutableId, ownerImmutableId }`.
  The connector checks that the host's repository and owner ids and the repository's owner and name still match before
  it reads, and answers `missing` when they don't.

### Editing files on the default branch

A workflow step that edits files in a repository reads the default branch's head, reads the tree at that commit, and
writes one commit on that head only if nobody wrote since. It declares the repository with `read` and `write-source`.

1. `repositories.defaultBranchHead({ id, pin })` answers `{ status: "found", branch, headCommit }`: the default
   branch's name and the commit at its head now. A repository with no commit yet, or none of that name, is `missing`.
   It needs `read`, under the same two grants as `checkRuns`: on the repository's id, or pinned to its immutable id,
   with the call passing `pin: { repositoryImmutableId, ownerImmutableId }`.
2. `repositories.archiveLink({ id, ref: headCommit, pin })` answers a short-lived address of the whole tree at that
   commit, so every file the step reads is of one commit.
3. `repositories.commitSource({ id, repositoryImmutableId, ownerImmutableId, branch, expectedHead: headCommit, title, files, deletions })`
   appends one commit to the default branch, only while its head is still `expectedHead`. It needs `write-source`
   pinned to the repository's immutable id.
   - `files` are `{ path, contents }`, each replacing or adding the whole file at `path`, with `contents` in base64.
   - `deletions` are `{ path }`, each deleting the file at `path`. It may be left out.
   - A commit may hold both, or either alone. A connector states its own limits on how many changes and how much
     content one commit holds, and refuses a path the host can't take or one named twice across the two lists.

```ts
const head = await ctx.runAction(components.github.repositories.defaultBranchHead, { connection, caller, id: "acme/skills", pin });
// { status: "found", branch: "main", headCommit: "f085c97…" }
const written = await ctx.runAction(components.github.repositories.commitSource, {
  connection,
  caller,
  id: "acme/skills",
  ...pin,
  branch: head.branch,
  expectedHead: head.headCommit,
  title: "Retire the old guide",
  files: [{ path: "guide/SKILL.md", contents: "IyBHdWlkZQo=" }],
  deletions: [{ path: "guide/old.md" }],
});
// { status: "committed", commit: "9b1e2c4…" }
// { status: "conflict" }: the branch moved since the head was read, or the default branch is another; read the head again
// { status: "missing" }: no such repository, or one that no longer matches the pin
// { status: "refused", reason: "…" }: no grant, invalid changes, or a deletion of a path the branch doesn't have at expectedHead
```

A deletion of a path the branch doesn't have at `expectedHead` refuses the whole commit and commits nothing, as an
invalid path does. It is not a `conflict`: the head is the one the caller read, so reading it again would answer the
same commit, and the same tree without that path.

### CI artifacts and commit history

A workflow that works from what CI kept for a commit, such as screenshots taken on the default branch, finds the run,
downloads what it needs, and asks how the commit relates to the last one it handled. It declares the repository with
`read`; a connector may need the host's own permission to read CI as well (see [Implementing it](#implementing-it)).
Each takes the optional `pin` of `checkRuns`.

- `ciArtifacts({ id, commit, pipeline })` reads one pipeline's runs for `commit`. `pipeline` is the path of the
  pipeline's definition in the repository, the file the host runs it from, so no connector guesses which of several
  pipelines is meant. Only runs the host started for `commit` on the default branch count; a pull request's run of the
  same commit doesn't. It answers:
  - `{ status: "finished", run, artifacts }` for the newest run that has finished, however it ended: a run whose deploy
    failed counts. `run` is `{ id, url }`, the host's id of the run and where a person sees it.
  - `{ status: "running", run }` while no run has finished and one is waiting or running. A run started again is running
    until its new attempt ends.
  - `{ status: "noRun" }` when the pipeline has no run for the commit, also for a commit the host doesn't have.
  - `{ status: "missing" }` when the repository doesn't exist or no longer matches the pin.

  `artifacts` holds every artifact of the run once, by the name the pipeline gave it, never a partial list; a run with
  more than 1,000 is refused. Each is `{ status: "available", id, name, sizeBytes, expiresAt }` or, once the host no
  longer holds it, `{ status: "expired", id, name }`. `sizeBytes` is what a download of it holds. `expiresAt` is when the
  host may delete it, unix ms, or null when it sets no date, which is no promise that it keeps it: a host may keep an
  artifact past its date, or delete one before. No host promises a hash of an artifact, so none is answered.
- `ciArtifactLink({ id, run, artifact })` answers `{ status: "issued", url, expiresAt }`: an address that downloads the
  artifact `ciArtifacts` listed under that `id`, as a zip archive of its files. `run` is the `run.id` it was listed with.
  The address needs no credential, so a worker streams the download from it directly; an artifact can be far larger than
  a Convex action holds (a docs site's build output is 82 MB). It may work for as little as a minute, so ask for it right
  before the download. It answers `{ status: "expired" }` when the host no longer holds the artifact, and
  `{ status: "missing" }` when the repository has no such artifact or another run made it. A run started again keeps its
  id, so the artifact itself has to say which attempt made it where that matters.
- `compareCommits({ id, base, head })` says how `head`'s history relates to `base`'s, two whole commit ids:
  - `{ status: "identical" }`;
  - `{ status: "ahead", aheadBy }` when `head` descends from `base`, by that many commits;
  - `{ status: "behind", behindBy }` when `base` descends from `head`;
  - `{ status: "diverged", mergeBase, aheadBy, behindBy }` when each has commits the other lacks, with their newest
    common commit;
  - `{ status: "unrelated" }` when they share none.

  A commit the host still holds answers by its history even when no branch holds it any more, so one a force push left
  behind is usually `diverged`; one the host no longer has is `{ status: "commitMissing" }`.

```ts
const found = yield* repository.ciArtifacts({ commit: head.headCommit, pipeline: ".ci/pipeline.yml" }, Option.none());
if (found.status === "finished") {
  // [{ status: "available", id: "901", name: "build-output", sizeBytes: 82000000, maybeExpiresAt: Option.some(…) }, …]
  const link = yield* repository.ciArtifactLink({ run: found.run.id, artifact: "901" }, Option.none());
  // { status: "issued", url: "https://…", maybeExpiresAt: Option.some(…) }: hand the url to a worker, never to a log
}
const history = yield* repository.compareCommits({ base: verifiedThrough, head: head.headCommit }, Option.none());
// { status: "ahead", aheadBy: 3 }, or diverged, unrelated, commitMissing after a force push
```

The definition is in `src/internal/public/git-host.ts`.

## Workflow steps

A workflow step reaches a repository through the platform's `Resources.Resources` service and this package's typed
client. The workflow declares the repository by a name of its own, and the organization binds that name to one
repository, so no call names the repository's id.

```ts
import { Resources } from "@jive-sh/workflow-platform";
import { gitHostClient } from "jive-resource-provider-git-host";

const resources = { skills: { provider: "git-host", type: "repository", permissions: ["read", "write-source"] } };
const access = { services: [Resources.Resources], resources: ["skills"] };

// Inside the step's run generator
const repository = gitHostClient(yield* Resources.Resources, "skills");
const found = yield* repository.get();
const head = yield* repository.defaultBranchHead(Option.none());
```

| Method | Answers |
| --- | --- |
| `get()` | `found` with the bound repository, its `immutableId` and `ownerImmutableId` included, or `missing` |
| `defaultBranchHead(maybePin)` | `found` with `branch` and `headCommit`, or `missing` |
| `archiveLink(ref, maybePin)` | `issued` with the tarball's `url` and `maybeExpiresAt`, none for an address with no end, or `missing` |
| `checkRuns(ref, maybePin)` | `found` with every check run for `ref`, or `missing` |
| `commitSource({ pin, branch, expectedHead, title, files, deletions })` | `committed` with the new `commit`, `conflict`, or `missing` |
| `ciArtifacts({ commit, pipeline }, maybePin)` | `finished` with `run` and every artifact (`maybeExpiresAt` on one `available`), `running` with `run`, `noRun`, or `missing` |
| `ciArtifactLink({ run, artifact }, maybePin)` | `issued` with the zip's `url` and `maybeExpiresAt`, `expired`, or `missing` |
| `compareCommits({ base, head }, maybePin)` | `identical`, `ahead` with `aheadBy`, `behind` with `behindBy`, `diverged` with `mergeBase` and both counts, `unrelated`, `commitMissing`, or `missing` |

`gitHostOrganizationClient(resources, name)` wraps a bound `organization` resource with `sourceToken()` and
`revokeToken(token)` ([A token for the organization's repositories](#a-token-for-the-organizations-repositories)).

`gitHostPullRequestClient(resources, name)` wraps a bound `pullRequest` resource with `get()`, `files()`, `comment(body)`,
and `merge({ expectedHeadCommit, maybeMethod, maybeCommitTitle, maybeCommitMessage })`.

Each can also answer `refused` with a reason. An answer outside the contract fails with `InvalidGitHostAnswer`.

- A read passes `Option.some(pin)` only under a grant pinned to the repository's immutable id; under a grant on its name
  it passes `Option.none()`.
- `commitSource` takes each file as `{ path, bytes }`, a `Uint8Array`, and sends it base64-encoded as `contents`. Its
  `pin` is the repository's `immutableId` and `ownerImmutableId`, which `get` answers.
- `commitSourceArguments(input)` answers exactly the arguments `commitSource` sends. A caller that must stay within a
  cap on a call's size, such as an organization's cap on a resource call's arguments, measures these.
- The `url` of `archiveLink` lets anyone holding it download the tree until it expires, and that of `ciArtifactLink`
  the artifact, so keep both out of logs and persisted workflow outputs.

## Implementing it

A connector lists this provider with every other provider its account offers, under one sign-in:

```ts
import { defineConnector } from "jive-abstract-connector";
import { gitHost } from "jive-resource-provider-git-host";

export const connector = defineConnector({ providers: [gitHost], system });
```

Its component then exposes `GitHostComponentApi`, and the connector's build fails when the component's functions
differ from it.

`ciArtifacts` and `ciArtifactLink` read the host's CI, which some hosts gate behind a permission of their own beside the
repository's contents. A connector whose sign-in lacks it answers `refused`, saying which permission the account must
grant, rather than `noRun`. For `ciArtifactLink` it reads the artifact's record first and checks the run it belongs to,
and only then asks the host for an address.

## Developing

```sh
bun install
bun run jive:cicd:build:plan
bun run jive:cicd:build
bun run jive:cicd:audit
bun run validate
```
