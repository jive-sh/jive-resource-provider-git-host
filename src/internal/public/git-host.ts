import { v, type Infer } from "convex/values";
import { Option } from "effect";
import {
  defineResourceProvider,
  defineResourceType,
  OPERATION_DEFAULTS,
  segmentedId,
  type ComponentName,
  type ProviderComponentApi,
} from "jive-abstract-resource-provider";

const organizationId = segmentedId({
  parts: [{ name: "organization", allowed: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/ }],
  ignoresCase: true,
  reach: "organization",
});
const repositoryId = segmentedId({
  parts: [
    { name: "organization", allowed: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/ },
    { name: "name", allowed: /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/ },
  ],
  ignoresCase: true,
  reach: "organization",
});

const pullRequestId = segmentedId({
  parts: [
    { name: "organization", allowed: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/ },
    { name: "repository", allowed: /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/ },
    { name: "number", allowed: /^[1-9][0-9]{0,9}$/ },
  ],
  ignoresCase: true,
  reach: "organization",
});

const visibility = v.union(v.literal("public"), v.literal("private"));
const mergeMethod = v.union(v.literal("merge"), v.literal("squash"), v.literal("rebase"));
const pullRequestFileStatus = v.union(
  v.literal("added"),
  v.literal("removed"),
  v.literal("modified"),
  v.literal("renamed"),
  v.literal("copied"),
  v.literal("changed"),
  v.literal("unchanged"),
);

/** The host's own lasting ids of a repository and its owner, which a read under a grant pinned to that repository names. */
const repositoryPin = v.object({ repositoryImmutableId: v.string(), ownerImmutableId: v.string() });

/** Payload emitted for pull request lifecycle events on a repository. */
export const pullRequestEventPayload = v.object({
  repository: v.string(),
  prNumber: v.number(),
  title: v.string(),
  author: v.string(),
  baseBranch: v.string(),
  headBranch: v.string(),
  headSha: v.string(),
  url: v.string(),
  labels: v.array(v.string()),
  draft: v.boolean(),
});

/** The inferred value type of {@link pullRequestEventPayload}. */
export type PullRequestEventPayload = Infer<typeof pullRequestEventPayload>;

/**
 * Payload emitted when a branch of a repository moved: commits were pushed to it, it was forced to another commit, or it
 * was made or deleted. `before` and `after` are full commit ids; a branch that was made has an all-zero `before`, and a
 * deleted one an all-zero `after`. A push of tags is no branch's and emits nothing.
 */
export const pushEventPayload = v.object({
  repository: v.string(),
  branch: v.string(),
  defaultBranch: v.string(),
  before: v.string(),
  after: v.string(),
  forced: v.boolean(),
  deleted: v.boolean(),
});

/** The inferred value type of {@link pushEventPayload}. */
export type PushEventPayload = Infer<typeof pushEventPayload>;

/** The reactions every git host supports on a comment, by the words the host's API uses for them. */
const commentReaction = v.union(
  v.literal("+1"),
  v.literal("-1"),
  v.literal("laugh"),
  v.literal("confused"),
  v.literal("heart"),
  v.literal("hooray"),
  v.literal("rocket"),
  v.literal("eyes"),
);

/**
 * Payload emitted when a conversation comment was posted on a pull request: which pull request and comment, the login
 * that wrote it, and where a person sees it. Its words are read with `pullRequestConversation`, so the event carries
 * none. A connector gives each such event the id `pull_request.comment.created:<commentId>`, so the same comment reported
 * twice is one event.
 */
export const pullRequestCommentEventPayload = v.object({
  repository: v.string(),
  prNumber: v.number(),
  commentId: v.string(),
  author: v.string(),
  url: v.string(),
});

/** The inferred value type of {@link pullRequestCommentEventPayload}. */
export type PullRequestCommentEventPayload = Infer<typeof pullRequestCommentEventPayload>;

/**
 * Payload emitted when an account reacted to a comment the connection posted on a pull request. A host that sends no
 * webhook for reactions, as GitHub doesn't, emits it from `events.poll`, for the connection's own comments of the last
 * 14 days that carry a reply key. A connector gives each such event the id
 * `pull_request.comment.reacted:<commentId>:<the host's id of the reaction>`.
 */
export const pullRequestCommentReactionEventPayload = v.object({
  repository: v.string(),
  prNumber: v.number(),
  commentId: v.string(),
  reaction: commentReaction,
  by: v.string(),
});

/** The inferred value type of {@link pullRequestCommentReactionEventPayload}. */
export type PullRequestCommentReactionEventPayload = Infer<typeof pullRequestCommentReactionEventPayload>;

/** An account's role on a repository, in words every git host has: it may administer it, push to it, only read it, or none. */
const repositoryRole = v.union(v.literal("administer"), v.literal("write"), v.literal("read"), v.literal("none"));

/** One conversation comment on a pull request, as `pullRequestConversation` reads it. */
const pullRequestComment = v.object({
  id: v.string(),
  /** The login that wrote it, or null for an account the host no longer has. */
  author: v.union(v.string(), v.null()),
  /** Its text, without the reply key's marker. */
  body: v.string(),
  createdAt: v.number(),
  updatedAt: v.number(),
  url: v.string(),
  /** Whether the connection's own account posted it. */
  byConnection: v.boolean(),
  /** The key `replyToPullRequest` posted it under, read only from a comment the connection posted; null otherwise. */
  key: v.union(v.string(), v.null()),
  reactions: v.array(v.object({ reaction: commentReaction, by: v.union(v.string(), v.null()) })),
});

/** One run of a CI pipeline: the host's id of it and where a person sees it. */
const ciRun = v.object({ id: v.string(), url: v.string() });

/**
 * One artifact a CI run kept, by the name the pipeline gave it: `available` with the bytes a download holds and when the
 * host may delete it (null when it sets no date), or `expired` once the host no longer holds it.
 */
const ciArtifact = v.union(
  v.object({
    status: v.literal("available"),
    id: v.string(),
    name: v.string(),
    sizeBytes: v.number(),
    expiresAt: v.union(v.number(), v.null()),
  }),
  v.object({ status: v.literal("expired"), id: v.string(), name: v.string() }),
);

/** Trusted pipeline issuer metadata supplied by the installed connector. Claim names describe the signed token. */
export interface GitHostPipelineIdentity {
  readonly issuer: string;
  readonly jwksUrl: string;
  readonly claims: {
    readonly repository: string;
    readonly repositoryId: string;
    readonly repositoryOwnerId: string;
    readonly workflowRef: string;
    readonly jobWorkflowRef: string;
    readonly ref: string;
    readonly refProtected: string;
    readonly eventName: string;
    readonly runnerEnvironment: string;
    readonly environment: string;
  };
}

/**
 * A git host: the organizations it has, the repositories in them and their pull requests. A repository is created with
 * its default branch protected against force pushes and deletion, administrators included. Where the host's plan refuses
 * that, `create` refuses the repository rather than answering it ready.
 */
export const gitHost = defineResourceProvider({
  kind: "git-host",
  resourceTypes: {
    organization: defineResourceType({
      module: "organizations",
      label: "Organizations",
      description: "Organizations on the host that own repositories",
      spec: v.object({ name: v.string() }),
      resource: v.object({ id: v.string(), name: v.string(), url: v.string() }),
      changes: v.object({}),
      parent: v.object({}),
      id: organizationId,
      createdIn: {
        id: organizationId,
        readId: ({ name }) => organizationId.fromParts({ organization: name }),
        write: (spec, { parts }) => ({ ...spec, name: parts.organization }),
      },
      listedIn: "everything",
      idAfterChanges: () => "unchanged",
      permissions: ["read", "administer", "write-source"],
      permissionCapabilities: {
        read: ["Read organization details", "List organizations"],
        administer: ["Create organizations", "Update organizations", "Delete organizations"],
        "write-source": [
          "Get a token, good for at most an hour, that pushes branches and opens pull requests and issues in every repository of the organization",
          "Revoke such a token before it expires",
        ],
      },
      // `write-source` on an organization reaches the source of every repository in it, so it is its own permission,
      // never implied by `read` or by `write-source` on one repository.
      requires: { create: "administer", get: "read", list: "read", update: "administer", remove: "administer" },
      operations: {
        /**
         * A token for the organization's repositories, as a tool that speaks the host's own API needs one (a dependency
         * updater, for example): it reads and pushes source, and opens and updates pull requests and issues, in every
         * repository the connection reaches in the organization, and nothing else. It expires at most an hour after it is
         * issued, at `expiresAt` (unix ms). `account` is who the host says the token acts as: `login`, and the `email`
         * the host attributes that account's commits to. The holder revokes it with `revokeToken` as soon as it is done.
         * A connection that can make no narrower credential than its own refuses.
         */
        sourceToken: {
          ...OPERATION_DEFAULTS,
          args: {},
          returns: v.union(
            v.object({
              status: v.literal("issued"),
              token: v.string(),
              expiresAt: v.number(),
              account: v.object({ login: v.string(), email: v.string() }),
            }),
            v.object({ status: v.literal("missing") }),
          ),
          requires: "write-source",
        },
        /**
         * Revokes a token `sourceToken` issued, at once. A token that has already expired or been revoked answers
         * `revoked` too. Never the connection's own credential, which the connector refuses to revoke.
         */
        revokeToken: {
          ...OPERATION_DEFAULTS,
          args: { accessToken: v.string() },
          returns: v.object({ status: v.literal("revoked") }),
          requires: "write-source",
        },
      },
    }),
    repository: defineResourceType({
      module: "repositories",
      label: "Repositories",
      description: "Git repositories with a protected default branch and an optional requirement for signed commits on push",
      spec: v.object({
        organization: v.string(),
        name: v.string(),
        visibility,
        defaultBranch: v.string(),
        requireSignedCommits: v.optional(v.boolean()),
      }),
      resource: v.object({
        id: v.string(),
        /** The host's own lasting id, which a grant may pin: a name can be given to another repository later. */
        immutableId: v.string(),
        /** The host's lasting id of the account that currently owns this repository. */
        ownerImmutableId: v.string(),
        organization: v.string(),
        name: v.string(),
        visibility,
        defaultBranch: v.string(),
        /** Whether force pushes to and deletion of the default branch are refused, for administrators too. */
        protected: v.boolean(),
        /** Whether pushes require verified commit signatures. Older connectors may omit this field. */
        requireSignedCommits: v.optional(v.boolean()),
        url: v.string(),
      }),
      changes: v.object({
        name: v.optional(v.string()),
        visibility: v.optional(visibility),
        protected: v.optional(v.literal(true)),
        requireSignedCommits: v.optional(v.literal(true)),
      }),
      parent: v.object({ organization: v.string() }),
      id: repositoryId,
      createdIn: {
        id: repositoryId,
        readId: ({ organization, name }) => repositoryId.fromParts({ organization, name }),
        write: (spec, { parts }) => ({ ...spec, organization: parts.organization, name: parts.name }),
      },
      listedIn: {
        id: organizationId,
        readId: ({ organization }) => organizationId.parseId(organization),
        write: (parent, { parts }) => ({ ...parent, organization: parts.organization }),
      },
      // A name the host can't have answers none, which refuses the update: "unchanged" would let it through on the old id's grant.
      idAfterChanges: ({ parts }, changes) =>
        Option.match(Option.fromUndefinedOr(changes.name), {
          onNone: () => "unchanged",
          onSome: (name) => repositoryId.fromParts({ organization: parts.organization, name }),
        }),
      permissions: ["read", "provision", "administer", "write-source", "comment"],
      permissionCapabilities: {
        read: [
          "Read repository details and list repositories",
          "Read the default branch head commit and download source archives",
          "Read check runs for branches, tags, and commits",
          "Check whether the connected account has write access to repository source",
          "Read the conversation comments and reactions of the repository's pull requests",
          "Read an account's role on the repository",
          "Read the artifacts a commit's CI pipeline kept, and get short-lived links that download them",
          "Compare the history of two commits",
        ],
        provision: ["Create repositories with a protected default branch"],
        administer: ["Rename repositories and change their visibility", "Enable default branch protection and signed commits", "Delete repositories"],
        "write-source": ["Commit file additions, updates, and deletions to a branch", "Dispatch lock-preparation workflow runs"],
        comment: [
          "Post conversation comments on the repository's pull requests, once per key",
          "Edit comments the connected account posted",
          "Add and remove the connected account's reactions on pull request comments",
        ],
      },
      // A source write names the repository's immutable ids, and reads name them only where asked, so only it is pinned.
      pinnedPermissions: ["write-source"],
      // `update` can rename a repository or make it public, so it is its own permission, never a deploy job's.
      requires: { create: "provision", get: "read", list: "read", update: "administer", remove: "administer" },
      operations: {
        /** A short-lived archive address. A pinned read verifies both immutable IDs and requires a full commit SHA. */
        archiveLink: {
          ...OPERATION_DEFAULTS,
          args: { ref: v.string(), pin: v.optional(repositoryPin) },
          returns: v.union(
            v.object({ status: v.literal("issued"), url: v.string(), expiresAt: v.union(v.number(), v.null()) }),
            v.object({ status: v.literal("missing") }),
          ),
          requires: "read",
        },
        /**
         * Every check run the host lists for a ref (a branch, a tag or a whole commit hash), never a partial list. A
         * pinned read verifies both immutable IDs and the repository's current owner and name before it reads.
         */
        checkRuns: {
          ...OPERATION_DEFAULTS,
          args: { ref: v.string(), pin: v.optional(repositoryPin) },
          returns: v.union(
            v.object({
              status: v.literal("found"),
              runs: v.array(
                v.object({
                  name: v.string(),
                  /** The host's word for where the run is: `queued`, `in_progress`, `completed` and the like. */
                  status: v.string(),
                  /** The host's word for how a completed run ended (`success`, `failure`, `cancelled` and the like); null before. */
                  conclusion: v.union(v.string(), v.null()),
                  /** The run's own one-line report and summary of its result, when it gives them. */
                  title: v.union(v.string(), v.null()),
                  summary: v.union(v.string(), v.null()),
                }),
              ),
            }),
            v.object({ status: v.literal("missing") }),
          ),
          requires: "read",
        },
        /**
         * What the newest finished run of one of the repository's CI pipelines kept for a commit. `pipeline` names the
         * pipeline by the path of its definition in the repository, so each host finds it without guessing. Only runs the
         * host started for `commit` on the repository's default branch count, never a pull request's. Of those, the newest
         * to have finished is `finished`, however it ended: a run whose deploy failed counts. With none finished, `running`
         * names the newest still waiting or running; a run started again is running until its new attempt ends. `noRun`
         * when the pipeline has no run for the commit, a commit the host doesn't have included. `artifacts` holds every
         * artifact of the run once, by its name, never a partial list: a run with more than 1,000 is refused. An
         * `available` artifact says how many bytes a download of it holds and when the host may delete it (none when the
         * host sets no date, which is no promise it keeps it); one the host no longer holds is `expired`. A pinned read
         * verifies both immutable IDs and the repository's current owner and name before it reads.
         */
        ciArtifacts: {
          ...OPERATION_DEFAULTS,
          args: { commit: v.string(), pipeline: v.string(), pin: v.optional(repositoryPin) },
          returns: v.union(
            v.object({ status: v.literal("finished"), run: ciRun, artifacts: v.array(ciArtifact) }),
            v.object({ status: v.literal("running"), run: ciRun }),
            v.object({ status: v.literal("noRun") }),
            v.object({ status: v.literal("missing") }),
          ),
          requires: "read",
        },
        /**
         * A short-lived address that downloads one artifact `ciArtifacts` listed, by its `id` and that of the `run` it
         * listed it under, as a zip archive of its files. The address needs no credential, so a worker that streams the
         * download uses it as it is; it works until `expiresAt` (unix ms, none for one with no end), which may be a minute
         * away. An artifact of any other run is `missing`, as one the repository doesn't have: the connector checks that the
         * host says this run made it before it asks for an address. `expired` when the host no longer holds the artifact. A
         * pinned read verifies both immutable IDs and the repository's current owner and name.
         */
        ciArtifactLink: {
          ...OPERATION_DEFAULTS,
          args: { run: v.string(), artifact: v.string(), pin: v.optional(repositoryPin) },
          returns: v.union(
            v.object({ status: v.literal("issued"), url: v.string(), expiresAt: v.union(v.number(), v.null()) }),
            v.object({ status: v.literal("expired") }),
            v.object({ status: v.literal("missing") }),
          ),
          requires: "read",
        },
        /**
         * How the history of `head` relates to that of `base`, two whole commit ids: `identical`; `ahead` when `head`
         * descends from `base`, by how many commits; `behind` when `base` descends from `head`; `diverged` when each has
         * commits the other lacks, with their newest common commit; `unrelated` when they share none. A commit the host
         * still holds answers by its history even when no branch holds it any more (after a force push it is usually
         * `diverged`); `commitMissing` when the host doesn't have one of them. A pinned read verifies both immutable IDs
         * and the repository's current owner and name before it reads.
         */
        compareCommits: {
          ...OPERATION_DEFAULTS,
          args: { base: v.string(), head: v.string(), pin: v.optional(repositoryPin) },
          returns: v.union(
            v.object({ status: v.literal("identical") }),
            v.object({ status: v.literal("ahead"), aheadBy: v.number() }),
            v.object({ status: v.literal("behind"), behindBy: v.number() }),
            v.object({ status: v.literal("diverged"), mergeBase: v.string(), aheadBy: v.number(), behindBy: v.number() }),
            v.object({ status: v.literal("unrelated") }),
            v.object({ status: v.literal("commitMissing") }),
            v.object({ status: v.literal("missing") }),
          ),
          requires: "read",
        },
        /**
         * The default branch's name and the commit at its head now: the `branch` and `expectedHead` a `commitSource` built on
         * this read passes, and the ref an `archiveLink` of that tree names. A repository with no commit yet is missing. A
         * pinned read verifies both immutable IDs and the repository's current owner and name before it reads.
         */
        defaultBranchHead: {
          ...OPERATION_DEFAULTS,
          args: { pin: v.optional(repositoryPin) },
          returns: v.union(v.object({ status: v.literal("found"), branch: v.string(), headCommit: v.string() }), v.object({ status: v.literal("missing") })),
          requires: "read",
        },
        /** Read-only probe of the connected account's source-write access to the pinned repository. */
        sourceWriteAccess: {
          ...OPERATION_DEFAULTS,
          args: { repositoryImmutableId: v.string(), ownerImmutableId: v.string() },
          returns: v.object({ writable: v.boolean() }),
          requires: "read",
        },
        /** Dispatches the pinned repository's standard caller and returns GitHub's run ID. */
        dispatchLockPreparation: {
          ...OPERATION_DEFAULTS,
          args: {
            repositoryImmutableId: v.string(),
            ownerImmutableId: v.string(),
            branch: v.string(),
            expectedHead: v.string(),
            package: v.string(),
            version: v.string(),
          },
          returns: v.union(
            v.object({ status: v.literal("dispatched"), runId: v.string() }),
            v.object({ status: v.literal("conflict") }),
            v.object({ status: v.literal("missing") }),
          ),
          requires: "write-source",
        },
        /**
         * Appends one commit to the pinned repository when the branch still has the prepared head. The commit adds or
         * replaces each of `files` and deletes each of `deletions`, together or either alone. A deletion of a path the
         * branch doesn't have at `expectedHead` refuses the whole commit, as an invalid path does: the head matched, so
         * reading it again would answer the same.
         */
        commitSource: {
          ...OPERATION_DEFAULTS,
          args: {
            repositoryImmutableId: v.string(),
            ownerImmutableId: v.string(),
            branch: v.string(),
            expectedHead: v.string(),
            title: v.string(),
            files: v.array(v.object({ path: v.string(), contents: v.string() })),
            deletions: v.optional(v.array(v.object({ path: v.string() }))),
          },
          returns: v.union(
            v.object({ status: v.literal("committed"), commit: v.string() }),
            v.object({ status: v.literal("conflict") }),
            v.object({ status: v.literal("missing") }),
          ),
          requires: "write-source",
        },
        /**
         * The conversation of one of the repository's pull requests: the pull request, the connection's own login, and
         * every conversation comment, oldest first, each with who reacted how. Comments on lines of the diff are review
         * threads of their own and are not in it. A pull request with more than 4,000 comments is refused rather than
         * answered in part.
         */
        pullRequestConversation: {
          ...OPERATION_DEFAULTS,
          args: { number: v.number() },
          returns: v.union(
            v.object({
              status: v.literal("found"),
              pullRequest: v.object({
                number: v.number(),
                title: v.string(),
                body: v.union(v.string(), v.null()),
                state: v.union(v.literal("open"), v.literal("closed"), v.literal("merged")),
                url: v.string(),
              }),
              /** The account the connection acts as, whose comments and reactions are the connection's. */
              account: v.object({ login: v.string() }),
              comments: v.array(pullRequestComment),
            }),
            v.object({ status: v.literal("missing") }),
          ),
          requires: "read",
        },
        /**
         * Posts a conversation comment on one of the repository's pull requests once per `key`: when the connection
         * already posted a comment there under `key`, it posts nothing and answers that one, `alreadyPosted`. The key is
         * kept in the comment itself, as a marker its readers don't see, since a connector keeps nothing; only the
         * connection's own comments are read for it.
         */
        replyToPullRequest: {
          ...OPERATION_DEFAULTS,
          args: { number: v.number(), key: v.string(), body: v.string() },
          returns: v.union(
            v.object({ status: v.literal("posted"), comment: v.string(), url: v.string() }),
            v.object({ status: v.literal("alreadyPosted"), comment: v.string(), url: v.string() }),
            v.object({ status: v.literal("missing") }),
          ),
          requires: "comment",
        },
        /** Replaces the text of a comment the connection posted, keeping its key. Any other comment is `notOwn`, unchanged. */
        editPullRequestComment: {
          ...OPERATION_DEFAULTS,
          args: { comment: v.string(), body: v.string() },
          returns: v.union(v.object({ status: v.literal("edited") }), v.object({ status: v.literal("notOwn") }), v.object({ status: v.literal("missing") })),
          requires: "comment",
        },
        /** Puts the connection's own reaction on a pull request comment, or takes it off; doing either twice changes nothing. */
        reactToPullRequestComment: {
          ...OPERATION_DEFAULTS,
          args: { comment: v.string(), reaction: commentReaction, on: v.boolean() },
          returns: v.union(v.object({ status: v.literal("reacted") }), v.object({ status: v.literal("missing") })),
          requires: "comment",
        },
        /**
         * An account's role on the repository, as the host says it is now: `administer`, `write` (it may push), `read`, or
         * `none` for an account with no access or none the host knows.
         */
        accountPermission: {
          ...OPERATION_DEFAULTS,
          args: { login: v.string() },
          returns: v.union(v.object({ status: v.literal("found"), role: repositoryRole }), v.object({ status: v.literal("missing") })),
          requires: "read",
        },
      },
      events: {
        "pull_request.opened": {
          description: "A pull request was opened against a repository.",
          payload: pullRequestEventPayload,
        },
        "pull_request.synchronize": {
          description: "A pull request branch was updated with new commits.",
          payload: pullRequestEventPayload,
        },
        push: {
          description: "A branch of a repository moved: commits were pushed to it, or it was forced, made or deleted.",
          payload: pushEventPayload,
        },
        "pull_request.comment.created": {
          description: "A conversation comment was posted on a pull request.",
          payload: pullRequestCommentEventPayload,
        },
        "pull_request.comment.reacted": {
          description: "An account reacted to a comment the connection posted on a pull request.",
          payload: pullRequestCommentReactionEventPayload,
        },
      },
    }),
    pullRequest: defineResourceType({
      module: "pullRequests",
      label: "Pull requests",
      description: "Proposals to merge one branch of a repository into another, and the commit their checks run on",
      spec: v.object({
        organization: v.string(),
        repository: v.string(),
        /** The branch of the same repository whose commits are proposed. */
        head: v.string(),
        /** The branch they would be merged into. */
        base: v.string(),
        title: v.string(),
        body: v.string(),
        draft: v.boolean(),
      }),
      resource: v.object({
        id: v.string(),
        organization: v.string(),
        repository: v.string(),
        number: v.number(),
        title: v.string(),
        body: v.union(v.string(), v.null()),
        /** `merged` once it was merged, which the host also reports as closed. */
        state: v.union(v.literal("open"), v.literal("closed"), v.literal("merged")),
        draft: v.boolean(),
        head: v.string(),
        /** The head branch's commit the host last saw: the ref `repositories.checkRuns` reads its checks at. */
        headCommit: v.string(),
        base: v.string(),
        /** The host login of the account that opened the pull request, or null when the host has none. */
        author: v.union(v.string(), v.null()),
        /** Label names attached to the pull request. */
        labels: v.array(v.string()),
        url: v.string(),
      }),
      changes: v.object({ title: v.optional(v.string()), body: v.optional(v.string()), state: v.optional(v.union(v.literal("open"), v.literal("closed"))) }),
      /** A listing is of the repository's open pull requests, only those from `head` when it is given. */
      parent: v.object({ organization: v.string(), repository: v.string(), head: v.optional(v.string()) }),
      id: pullRequestId,
      // A pull request has no id before it exists, so creating one is decided on the repository it is opened in.
      createdIn: {
        id: repositoryId,
        readId: ({ organization, repository }) => repositoryId.fromParts({ organization, name: repository }),
        write: (spec, { parts }) => ({ ...spec, organization: parts.organization, repository: parts.name }),
      },
      listedIn: {
        id: repositoryId,
        readId: ({ organization, repository }) => repositoryId.fromParts({ organization, name: repository }),
        write: (parent, { parts }) => ({ ...parent, organization: parts.organization, repository: parts.name }),
      },
      idAfterChanges: () => "unchanged",
      permissions: ["read", "write-source", "comment", "merge"],
      permissionCapabilities: {
        read: ["Read pull request details and list open pull requests", "Read changed files and diffs for a pull request"],
        "write-source": ["Open new pull requests", "Edit pull request titles and descriptions", "Close and reopen pull requests without merging"],
        comment: ["Post conversation comments on pull requests"],
        merge: ["Merge pull requests under repository branch protection and check policies"],
      },
      // Opening, editing and closing a pull request proposes changes to the repository's source and merges nothing, so
      // they need `write-source`, as committing does. Commenting (`comment`) and merging (`merge`) are separate so
      // holders that propose, edit or comment on pull requests cannot merge unless explicitly granted `merge`. A host
      // never deletes a pull request: `remove` refuses.
      requires: { create: "write-source", get: "read", list: "read", update: "write-source", remove: "write-source" },
      operations: {
        /**
         * Every file changed by the pull request and the head commit it was read at, never a partial list. A pull
         * request whose files changed while they were read, or that exceeds the host's listing cap, is refused.
         */
        files: {
          ...OPERATION_DEFAULTS,
          args: {},
          returns: v.union(
            v.object({
              status: v.literal("found"),
              headCommit: v.string(),
              files: v.array(
                v.object({
                  path: v.string(),
                  status: pullRequestFileStatus,
                  additions: v.number(),
                  deletions: v.number(),
                  changes: v.number(),
                  /** Unified diff patch for the file, or null when the host omits it (binary, empty, or too large). */
                  patch: v.union(v.string(), v.null()),
                  /** Previous path when the file was renamed or copied; null otherwise. */
                  previousPath: v.union(v.string(), v.null()),
                }),
              ),
            }),
            v.object({ status: v.literal("missing") }),
          ),
          requires: "read",
        },
        /** Posts a conversation comment on the pull request (never on a plain issue). */
        comment: {
          ...OPERATION_DEFAULTS,
          args: { body: v.string() },
          returns: v.union(v.object({ status: v.literal("commented"), commentId: v.string(), url: v.string() }), v.object({ status: v.literal("missing") })),
          requires: "comment",
        },
        /**
         * Merges the pull request under repository policy only while its head is still `expectedHeadCommit` (40 lowercase
         * hex digits). Never bypasses branch protection or required checks.
         */
        merge: {
          ...OPERATION_DEFAULTS,
          args: {
            expectedHeadCommit: v.string(),
            method: v.optional(mergeMethod),
            commitTitle: v.optional(v.string()),
            commitMessage: v.optional(v.string()),
          },
          returns: v.union(
            v.object({ status: v.literal("merged"), commit: v.string() }),
            v.object({ status: v.literal("conflict"), reason: v.string() }),
            v.object({ status: v.literal("notMergeable"), reason: v.string() }),
            v.object({ status: v.literal("missing") }),
          ),
          requires: "merge",
        },
      },
    }),
  },
});

/** The functions a git host connector exposes, as the build checks them. */
export type GitHostComponentApi<Name extends ComponentName = ComponentName> = ProviderComponentApi<typeof gitHost, Name>;
