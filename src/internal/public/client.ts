import { Data, Effect, Option, pipe, Record, Redacted, Schema } from "effect";
import { gitHost } from "./git-host";

/** The platform's `Resources` service as a step reaches it: one resource function of the connector a declared resource is bound to. */
export interface ResourceCalls<Failure> {
  call(input: {
    readonly resource: string;
    readonly module: string;
    readonly function: string;
    readonly args: Readonly<Record<string, unknown>>;
  }): Effect.fn.Return<unknown, Failure>;
}

export type Refused = { readonly status: "refused"; readonly reason: string };

export class InvalidGitHostAnswer extends Data.TaggedError("InvalidGitHostAnswer")<{
  readonly operation: string;
}> {}

/** The host's lasting ids of a repository and its owner, which a grant pinned to the repository checks. */
export interface RepositoryPin {
  readonly repositoryImmutableId: string;
  readonly ownerImmutableId: string;
}

const refused = Schema.Struct({ status: Schema.Literal("refused"), reason: Schema.String });
const missing = Schema.Struct({ status: Schema.Literal("missing") });

const getAnswer = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("found"),
    resource: Schema.Struct({
      id: Schema.String,
      immutableId: Schema.String,
      ownerImmutableId: Schema.String,
      organization: Schema.String,
      name: Schema.String,
      visibility: Schema.Literals(["public", "private"]),
      defaultBranch: Schema.String,
      protected: Schema.Boolean,
      requireSignedCommits: Schema.optionalKey(Schema.Boolean),
      url: Schema.String,
    }),
  }),
  missing,
  refused,
]);
/** What the client's `get` answers: the repository the binding names, or why not. */
export type GetRepositoryAnswer = typeof getAnswer.Type;

const defaultBranchHeadAnswer = Schema.Union([
  Schema.Struct({ status: Schema.Literal("found"), branch: Schema.String, headCommit: Schema.String }),
  missing,
  refused,
]);
export type DefaultBranchHeadAnswer = typeof defaultBranchHeadAnswer.Type;

const archiveLinkAnswer = Schema.Union([
  pipe(
    Schema.Struct({
      status: Schema.Literal("issued"),
      url: Schema.String.check(Schema.isPattern(/^https:\/\//)),
      /** When the address stops working, unix ms; none for one that has no end. */
      maybeExpiresAt: Schema.OptionFromNullOr(Schema.Finite),
    }),
    Schema.encodeKeys({ maybeExpiresAt: "expiresAt" }),
  ),
  missing,
  refused,
]);
/** What the client's `archiveLink` answers: a connector's answer, with an `Option` for when the address expires. */
export type ArchiveLinkAnswer = typeof archiveLinkAnswer.Type;

const checkRunSchema = pipe(
  Schema.Struct({
    name: Schema.String,
    status: Schema.String,
    maybeConclusion: Schema.OptionFromNullOr(Schema.String),
    maybeTitle: Schema.OptionFromNullOr(Schema.String),
    maybeSummary: Schema.OptionFromNullOr(Schema.String),
  }),
  Schema.encodeKeys({ maybeConclusion: "conclusion", maybeTitle: "title", maybeSummary: "summary" }),
);
export type CheckRun = typeof checkRunSchema.Type;

const checkRunsAnswer = Schema.Union([Schema.Struct({ status: Schema.Literal("found"), runs: Schema.Array(checkRunSchema) }), missing, refused]);
export type CheckRunsAnswer = typeof checkRunsAnswer.Type;

const commitShaPattern = /^[0-9a-f]{40}$/;
const repositoryIdPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;

const hasControlCharacter = (value: string): boolean => {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

const isSafeRelativePosixPath = (path: string): boolean => {
  if (path.length === 0 || path.includes("\\") || hasControlCharacter(path)) return false;
  return path.split("/").every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
};

const repositorySubmoduleSchema = Schema.Struct({
  path: Schema.String,
  repository: Schema.String.check(Schema.isPattern(repositoryIdPattern)),
  commit: Schema.String.check(Schema.isPattern(commitShaPattern)),
});
export type RepositorySubmodule = typeof repositorySubmoduleSchema.Type;

const submodulesAnswer = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("complete"),
    commit: Schema.String.check(Schema.isPattern(commitShaPattern)),
    submodules: Schema.Array(repositorySubmoduleSchema),
  }),
  Schema.Struct({ status: Schema.Literal("incomplete"), reason: Schema.String.check(Schema.isPattern(/\S/)) }),
  missing,
  refused,
]);
/** What the client's `submodules` answers: direct submodules at one commit, why the list is incomplete, or why not. */
export type SubmodulesAnswer = typeof submodulesAnswer.Type;

const hasValidSubmodules = (submodules: ReadonlyArray<RepositorySubmodule>): boolean =>
  submodules.every((submodule) => isSafeRelativePosixPath(submodule.path)) && new Set(submodules.map((submodule) => submodule.path)).size === submodules.length;

/** What a commit takes as a connector gets it: each file's bytes base64-encoded, and every deletion by its path. */
const commitSourceRequest = Schema.Struct({
  repositoryImmutableId: Schema.String,
  ownerImmutableId: Schema.String,
  branch: Schema.String,
  expectedHead: Schema.String,
  title: Schema.String,
  files: Schema.Array(pipe(Schema.Struct({ path: Schema.String, bytes: Schema.Uint8ArrayFromBase64 }), Schema.encodeKeys({ bytes: "contents" }))),
  deletions: Schema.Array(Schema.Struct({ path: Schema.String })),
});
/** One commit as the client takes it: the repository's pin, the head it was built on, and its changes. */
export interface CommitSourceInput {
  readonly pin: RepositoryPin;
  readonly branch: string;
  readonly expectedHead: string;
  readonly title: string;
  readonly files: ReadonlyArray<{ readonly path: string; readonly bytes: Uint8Array }>;
  readonly deletions: ReadonlyArray<{ readonly path: string }>;
}

const commitSourceAnswer = Schema.Union([
  Schema.Struct({ status: Schema.Literal("committed"), commit: Schema.String }),
  Schema.Struct({ status: Schema.Literal("conflict") }),
  missing,
  refused,
]);
export type CommitSourceAnswer = typeof commitSourceAnswer.Type;

const pullRequestResource = pipe(
  Schema.Struct({
    id: Schema.String,
    organization: Schema.String,
    repository: Schema.String,
    number: Schema.Int.check(Schema.isGreaterThan(0)),
    title: Schema.String,
    maybeBody: Schema.OptionFromNullOr(Schema.String),
    state: Schema.Literals(["open", "closed", "merged"]),
    draft: Schema.Boolean,
    head: Schema.String,
    headCommit: Schema.String,
    base: Schema.String,
    maybeAuthor: Schema.OptionFromNullOr(Schema.String),
    labels: Schema.Array(Schema.String),
    url: Schema.String,
  }),
  Schema.encodeKeys({ maybeBody: "body", maybeAuthor: "author" }),
);

const getPullRequestAnswer = Schema.Union([Schema.Struct({ status: Schema.Literal("found"), resource: pullRequestResource }), missing, refused]);
export type GetPullRequestAnswer = typeof getPullRequestAnswer.Type;

const pullRequestFileSchema = pipe(
  Schema.Struct({
    path: Schema.String,
    status: Schema.Literals(["added", "removed", "modified", "renamed", "copied", "changed", "unchanged"]),
    additions: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    deletions: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    changes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    maybePatch: Schema.OptionFromNullOr(Schema.String),
    maybePreviousPath: Schema.OptionFromNullOr(Schema.String),
  }),
  Schema.encodeKeys({ maybePatch: "patch", maybePreviousPath: "previousPath" }),
);
export type PullRequestFile = typeof pullRequestFileSchema.Type;

const pullRequestFilesAnswer = Schema.Union([
  Schema.Struct({ status: Schema.Literal("found"), headCommit: Schema.String, files: Schema.Array(pullRequestFileSchema) }),
  missing,
  refused,
]);
export type PullRequestFilesAnswer = typeof pullRequestFilesAnswer.Type;

const commentPullRequestAnswer = Schema.Union([
  Schema.Struct({ status: Schema.Literal("commented"), commentId: Schema.String, url: Schema.String }),
  missing,
  refused,
]);
export type CommentPullRequestAnswer = typeof commentPullRequestAnswer.Type;

export type MergeMethod = "merge" | "squash" | "rebase";

export interface MergePullRequestInput {
  readonly expectedHeadCommit: string;
  readonly maybeMethod: Option.Option<MergeMethod>;
  readonly maybeCommitTitle: Option.Option<string>;
  readonly maybeCommitMessage: Option.Option<string>;
}

const mergePullRequestAnswer = Schema.Union([
  Schema.Struct({ status: Schema.Literal("merged"), commit: Schema.String }),
  Schema.Struct({ status: Schema.Literal("conflict"), reason: Schema.String }),
  Schema.Struct({ status: Schema.Literal("notMergeable"), reason: Schema.String }),
  missing,
  refused,
]);
export type MergePullRequestAnswer = typeof mergePullRequestAnswer.Type;

const commentReaction = Schema.Literals(["+1", "-1", "laugh", "confused", "heart", "hooray", "rocket", "eyes"]);
/** A reaction on a pull request comment, by the word the host's API uses for it. */
export type CommentReaction = typeof commentReaction.Type;

const pullRequestCommentSchema = pipe(
  Schema.Struct({
    id: Schema.String,
    /** The login that wrote it; none for an account the host no longer has. */
    maybeAuthor: Schema.OptionFromNullOr(Schema.String),
    body: Schema.String,
    createdAt: Schema.Finite,
    updatedAt: Schema.Finite,
    url: Schema.String,
    byConnection: Schema.Boolean,
    /** The key the connection posted it under; none for any other comment. */
    maybeKey: Schema.OptionFromNullOr(Schema.String),
    reactions: Schema.Array(
      pipe(Schema.Struct({ reaction: commentReaction, maybeBy: Schema.OptionFromNullOr(Schema.String) }), Schema.encodeKeys({ maybeBy: "by" })),
    ),
  }),
  Schema.encodeKeys({ maybeAuthor: "author", maybeKey: "key" }),
);
/** One conversation comment on a pull request, as the client reads it. */
export type PullRequestComment = typeof pullRequestCommentSchema.Type;

const pullRequestConversationAnswer = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("found"),
    pullRequest: pipe(
      Schema.Struct({
        number: Schema.Int.check(Schema.isGreaterThan(0)),
        title: Schema.String,
        maybeBody: Schema.OptionFromNullOr(Schema.String),
        state: Schema.Literals(["open", "closed", "merged"]),
        url: Schema.String,
      }),
      Schema.encodeKeys({ maybeBody: "body" }),
    ),
    account: Schema.Struct({ login: Schema.String }),
    comments: Schema.Array(pullRequestCommentSchema),
  }),
  missing,
  refused,
]);
/** What the client's `pullRequestConversation` answers: a pull request of the bound repository and its comments, or why not. */
export type PullRequestConversationAnswer = typeof pullRequestConversationAnswer.Type;

const replyToPullRequestAnswer = Schema.Union([
  Schema.Struct({ status: Schema.Literals(["posted", "alreadyPosted"]), comment: Schema.String, url: Schema.String }),
  missing,
  refused,
]);
export type ReplyToPullRequestAnswer = typeof replyToPullRequestAnswer.Type;

const editPullRequestCommentAnswer = Schema.Union([Schema.Struct({ status: Schema.Literals(["edited", "notOwn"]) }), missing, refused]);
export type EditPullRequestCommentAnswer = typeof editPullRequestCommentAnswer.Type;

const reactToPullRequestCommentAnswer = Schema.Union([Schema.Struct({ status: Schema.Literal("reacted") }), missing, refused]);
export type ReactToPullRequestCommentAnswer = typeof reactToPullRequestCommentAnswer.Type;

const accountPermissionAnswer = Schema.Union([
  Schema.Struct({ status: Schema.Literal("found"), role: Schema.Literals(["administer", "write", "read", "none"]) }),
  missing,
  refused,
]);
/** What the client's `accountPermission` answers: the account's role on the bound repository now, or why not. */
export type AccountPermissionAnswer = typeof accountPermissionAnswer.Type;

/**
 * The arguments `commitSource` sends for `input`, as a connector gets them. A caller that must stay within a limit on a
 * call's size (an organization's cap on a resource call's arguments) measures these, which are exactly what is sent. Pure.
 */
export const commitSourceArguments = (input: CommitSourceInput): Readonly<Record<string, unknown>> =>
  Schema.encodeSync(commitSourceRequest)({
    repositoryImmutableId: input.pin.repositoryImmutableId,
    ownerImmutableId: input.pin.ownerImmutableId,
    branch: input.branch,
    expectedHead: input.expectedHead,
    title: input.title,
    files: input.files,
    deletions: input.deletions,
  });

/**
 * A repository's typed client for a workflow step: the organization resolves the declared resource name to the repository
 * it bound, so no call names the repository's id. Reads under a grant pinned to the repository's immutable id pass `pin`.
 */
export const gitHostClient = <Failure>(calls: ResourceCalls<Failure>, resource: string) => {
  const module = gitHost.resourceTypes.repository.module;
  const ask = <A, I>(operation: string, args: Readonly<Record<string, unknown>>, answer: Schema.Codec<A, I>) =>
    Effect.flatMap(
      Effect.gen(() => calls.call({ resource, module, function: operation, args })),
      (raw) => Schema.decodeUnknownEffect(answer)(raw).pipe(Effect.mapError(() => new InvalidGitHostAnswer({ operation }))),
    );
  const askStrict = <A, I>(operation: string, args: Readonly<Record<string, unknown>>, answer: Schema.Codec<A, I>, validate: (decoded: A) => boolean) =>
    Effect.flatMap(
      Effect.gen(() => calls.call({ resource, module, function: operation, args })),
      (raw) =>
        Schema.decodeUnknownEffect(answer, { onExcessProperty: "error" })(raw).pipe(
          Effect.mapError(() => new InvalidGitHostAnswer({ operation })),
          Effect.flatMap((decoded) => (validate(decoded) ? Effect.succeed(decoded) : Effect.fail(new InvalidGitHostAnswer({ operation })))),
        ),
    );
  /** A read's `pin`: given only under a grant pinned to the repository's immutable id. */
  const pinned = (maybePin: Option.Option<RepositoryPin>) => Record.getSomes({ pin: Option.map(maybePin, (pin) => ({ ...pin })) });

  return {
    /** The bound repository, with the immutable ids a commit and a pinned read name. */
    *get(): Effect.fn.Return<GetRepositoryAnswer, Failure | InvalidGitHostAnswer> {
      return yield* ask("get", {}, getAnswer);
    },
    /** The default branch's name and its head commit now: the `branch` and `expectedHead` of a commit built on this read. */
    *defaultBranchHead(maybePin: Option.Option<RepositoryPin>): Effect.fn.Return<DefaultBranchHeadAnswer, Failure | InvalidGitHostAnswer> {
      return yield* ask("defaultBranchHead", pinned(maybePin), defaultBranchHeadAnswer);
    },
    /**
     * A short-lived address of the whole tree at `ref` as a gzipped tarball. Anyone holding the address can download the
     * tree until it expires, so it never goes in a log or a persisted output.
     */
    *archiveLink(ref: string, maybePin: Option.Option<RepositoryPin>): Effect.fn.Return<ArchiveLinkAnswer, Failure | InvalidGitHostAnswer> {
      return yield* ask("archiveLink", { ref, ...pinned(maybePin) }, archiveLinkAnswer);
    },
    /** Every check run the host lists for `ref` (a branch, tag or whole commit hash), never a partial list. */
    *checkRuns(ref: string, maybePin: Option.Option<RepositoryPin>): Effect.fn.Return<CheckRunsAnswer, Failure | InvalidGitHostAnswer> {
      return yield* ask("checkRuns", { ref, ...pinned(maybePin) }, checkRunsAnswer);
    },
    /**
     * Every direct git submodule declared in the repository at `maybeCommit`, or at a single read of the default branch
     * head when `maybeCommit` is none.
     */
    *submodules(maybeCommit: Option.Option<string>): Effect.fn.Return<SubmodulesAnswer, Failure | InvalidGitHostAnswer> {
      return yield* askStrict(
        "submodules",
        Record.getSomes({ commit: maybeCommit }),
        submodulesAnswer,
        (decoded) => decoded.status !== "complete" || hasValidSubmodules(decoded.submodules),
      );
    },
    /**
     * Appends one commit to `branch` only while its head is still `expectedHead`: `conflict` when anyone wrote since, and
     * nothing is committed. A deletion of a path the branch doesn't hold at `expectedHead` is refused, and so is the commit.
     */
    *commitSource(input: CommitSourceInput): Effect.fn.Return<CommitSourceAnswer, Failure | InvalidGitHostAnswer> {
      return yield* ask("commitSource", commitSourceArguments(input), commitSourceAnswer);
    },
    /** One of the bound repository's pull requests by its number, with every conversation comment and who reacted how. */
    *pullRequestConversation(number: number): Effect.fn.Return<PullRequestConversationAnswer, Failure | InvalidGitHostAnswer> {
      return yield* ask("pullRequestConversation", { number }, pullRequestConversationAnswer);
    },
    /** Posts `body` on the pull request once per `key`: again with the same key posts nothing and answers the first, `alreadyPosted`. */
    *replyToPullRequest(input: {
      readonly number: number;
      readonly key: string;
      readonly body: string;
    }): Effect.fn.Return<ReplyToPullRequestAnswer, Failure | InvalidGitHostAnswer> {
      return yield* ask("replyToPullRequest", { number: input.number, key: input.key, body: input.body }, replyToPullRequestAnswer);
    },
    /** Replaces the text of a comment the connection posted; any other comment is `notOwn`, and stays as it is. */
    *editPullRequestComment(input: {
      readonly comment: string;
      readonly body: string;
    }): Effect.fn.Return<EditPullRequestCommentAnswer, Failure | InvalidGitHostAnswer> {
      return yield* ask("editPullRequestComment", { comment: input.comment, body: input.body }, editPullRequestCommentAnswer);
    },
    /** Puts the connection's reaction on a pull request comment, or takes it off. */
    *reactToPullRequestComment(input: {
      readonly comment: string;
      readonly reaction: CommentReaction;
      readonly on: boolean;
    }): Effect.fn.Return<ReactToPullRequestCommentAnswer, Failure | InvalidGitHostAnswer> {
      return yield* ask("reactToPullRequestComment", { comment: input.comment, reaction: input.reaction, on: input.on }, reactToPullRequestCommentAnswer);
    },
    /** An account's role on the bound repository, as the host says it is now. */
    *accountPermission(login: string): Effect.fn.Return<AccountPermissionAnswer, Failure | InvalidGitHostAnswer> {
      return yield* ask("accountPermission", { login }, accountPermissionAnswer);
    },
  };
};

const sourceTokenAnswer = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("issued"),
    /** Held as `Redacted`, so a log, a note or an error that prints it prints `<redacted>`. */
    token: Schema.RedactedFromValue(Schema.String, { label: "source token", disallowEncode: true }),
    /** When the host stops accepting the token, unix ms. */
    expiresAt: Schema.Finite,
    account: Schema.Struct({ login: Schema.String, email: Schema.String }),
  }),
  missing,
  refused,
]);
/** What the client's `sourceToken` answers: a token for the bound organization's repositories, or why not. */
export type SourceTokenAnswer = typeof sourceTokenAnswer.Type;

const revokeTokenAnswer = Schema.Union([Schema.Struct({ status: Schema.Literal("revoked") }), refused]);
export type RevokeTokenAnswer = typeof revokeTokenAnswer.Type;

/**
 * An organization's typed client for a workflow step: the organization running the workflow resolves the declared resource
 * name to the git host organization it bound, so no call names it.
 */
export const gitHostOrganizationClient = <Failure>(calls: ResourceCalls<Failure>, resource: string) => {
  const module = gitHost.resourceTypes.organization.module;
  const ask = <A, I>(operation: string, args: Readonly<Record<string, unknown>>, answer: Schema.Codec<A, I>) =>
    Effect.flatMap(
      Effect.gen(() => calls.call({ resource, module, function: operation, args })),
      (raw) => Schema.decodeUnknownEffect(answer)(raw).pipe(Effect.mapError(() => new InvalidGitHostAnswer({ operation }))),
    );

  return {
    /**
     * A token that pushes source and opens pull requests and issues in every repository of the bound organization, for at
     * most an hour. Give it back with `revokeToken` as soon as the work is done, however it ended.
     */
    *sourceToken(): Effect.fn.Return<SourceTokenAnswer, Failure | InvalidGitHostAnswer> {
      return yield* ask("sourceToken", {}, sourceTokenAnswer);
    },
    /** Revokes a token `sourceToken` gave; one already expired or revoked answers `revoked` too. */
    *revokeToken(token: Redacted.Redacted<string>): Effect.fn.Return<RevokeTokenAnswer, Failure | InvalidGitHostAnswer> {
      return yield* ask("revokeToken", { accessToken: Redacted.value(token) }, revokeTokenAnswer);
    },
  };
};

/** A pull request's typed client for a workflow step: the organization resolves the declared resource name to the pull request it bound. */
export const gitHostPullRequestClient = <Failure>(calls: ResourceCalls<Failure>, resource: string) => {
  const module = gitHost.resourceTypes.pullRequest.module;
  const ask = <A, I>(operation: string, args: Readonly<Record<string, unknown>>, answer: Schema.Codec<A, I>) =>
    Effect.flatMap(
      Effect.gen(() => calls.call({ resource, module, function: operation, args })),
      (raw) => Schema.decodeUnknownEffect(answer)(raw).pipe(Effect.mapError(() => new InvalidGitHostAnswer({ operation }))),
    );

  return {
    /** Reads the bound pull request, open, closed or merged. */
    *get(): Effect.fn.Return<GetPullRequestAnswer, Failure | InvalidGitHostAnswer> {
      return yield* ask("get", {}, getPullRequestAnswer);
    },
    /** Reads every file changed by the bound pull request and the head commit they belong to. */
    *files(): Effect.fn.Return<PullRequestFilesAnswer, Failure | InvalidGitHostAnswer> {
      return yield* ask("files", {}, pullRequestFilesAnswer);
    },
    /** Posts a conversation comment on the bound pull request. */
    *comment(body: string): Effect.fn.Return<CommentPullRequestAnswer, Failure | InvalidGitHostAnswer> {
      return yield* ask("comment", { body }, commentPullRequestAnswer);
    },
    /** Merges the bound pull request under repository policy only while its head is still `expectedHeadCommit`. */
    *merge(input: MergePullRequestInput): Effect.fn.Return<MergePullRequestAnswer, Failure | InvalidGitHostAnswer> {
      const args = {
        expectedHeadCommit: input.expectedHeadCommit,
        ...Record.getSomes({
          method: input.maybeMethod,
          commitTitle: input.maybeCommitTitle,
          commitMessage: input.maybeCommitMessage,
        }),
      };
      return yield* ask("merge", args, mergePullRequestAnswer);
    },
  };
};
