import { describe, expect, expectTypeOf, test } from "bun:test";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { Option, Result, Schema } from "effect";
import {
  extractResourceProviderManifest,
  isSafeId,
  ResourceProviderManifestSchema,
  validateResourceProvider,
  type EventNamesOf,
  type EventPayloadOf,
  type OperationDefinition,
} from "jive-abstract-resource-provider";
import * as providerModule from "./index";
import {
  gitHost,
  incompleteInitialProtection,
  initialRepository,
  pullRequestCommentEventPayload,
  pullRequestCommentReactionEventPayload,
  pullRequestEventPayload,
  pushEventPayload,
  readyInitialRepository,
  type GitHostComponentApi,
  type GitHostPipelineIdentity,
  type IncompleteInitialProtection,
  type InitialRepository,
  type PullRequestCommentEventPayload,
  type PullRequestCommentReactionEventPayload,
  type PullRequestEventPayload,
  type PushEventPayload,
  type ReadyInitialRepository,
} from "./index";

/** What a listing under a parent is decided on. */
const placeListed = <Place extends object>(listed: Place | "everything"): Place =>
  listed === "everything" ? expect.unreachable("the type is listed under a parent") : listed;

describe("git-host resource types and ids", () => {
  test("organization, repository, and pullRequest ids parse and reject unsafe input", () => {
    const { organization, repository, pullRequest } = gitHost.resourceTypes;

    const parsedOrg = { id: "acme-org", reach: "acme-org", parts: { organization: "Acme-Org" } };
    expect(organization.id.parseId("Acme-Org")).toEqual(Option.some(parsedOrg));
    expect(isSafeId(parsedOrg)).toBe(true);
    for (const text of ["-bad", "acme/site"]) expect(organization.id.parseId(text)).toEqual(Option.none());

    const parsedRepo = { id: "acme/my.repo_1", reach: "acme", parts: { organization: "Acme", name: "My.Repo_1" } };
    expect(repository.id.parseId("Acme/My.Repo_1")).toEqual(Option.some(parsedRepo));
    expect(isSafeId(parsedRepo)).toBe(true);
    for (const text of ["acme/.", "acme/..", "acme"]) expect(repository.id.parseId(text)).toEqual(Option.none());

    const parsedPr = { id: "acme/site/42", reach: "acme", parts: { organization: "Acme", repository: "Site", number: "42" } };
    expect(pullRequest.id.parseId("Acme/Site/42")).toEqual(Option.some(parsedPr));
    expect(isSafeId(parsedPr)).toBe(true);
    for (const text of ["acme/site/0", "acme/site/abc"]) expect(pullRequest.id.parseId(text)).toEqual(Option.none());
  });
});

describe("jive-abstract-resource-provider contract validation", () => {
  const source = { packageName: "jive-resource-provider-git-host", maybeConfiguredKind: Option.none() };

  test("extractResourceProviderManifest discovers gitHost as the single provider export", () => {
    const manifest = Result.getOrThrow(extractResourceProviderManifest({ ...source, entry: providerModule }));
    expect(manifest.kind).toBe("git-host");
    expect(manifest.exportName).toBe("gitHost");
    expect(manifest.resourceTypes.map(({ name, module, idParts }) => ({ name, module, idParts }))).toEqual([
      { name: "organization", module: "organizations", idParts: Option.some(["organization"]) },
      { name: "repository", module: "repositories", idParts: Option.some(["organization", "name"]) },
      { name: "pullRequest", module: "pullRequests", idParts: Option.some(["organization", "repository", "number"]) },
    ]);

    const published = Schema.encodeSync(ResourceProviderManifestSchema)(manifest);
    expect(Schema.decodeUnknownSync(ResourceProviderManifestSchema, { onExcessProperty: "error" })(published)).toEqual(manifest);

    const expectedEventPayload = {
      type: "object" as const,
      value: {
        repository: { fieldType: { type: "string" as const }, optional: false },
        prNumber: { fieldType: { type: "number" as const }, optional: false },
        title: { fieldType: { type: "string" as const }, optional: false },
        author: { fieldType: { type: "string" as const }, optional: false },
        baseBranch: { fieldType: { type: "string" as const }, optional: false },
        headBranch: { fieldType: { type: "string" as const }, optional: false },
        headSha: { fieldType: { type: "string" as const }, optional: false },
        url: { fieldType: { type: "string" as const }, optional: false },
        labels: { fieldType: { type: "array" as const, value: { type: "string" as const } }, optional: false },
        draft: { fieldType: { type: "boolean" as const }, optional: false },
      },
    };
    expect(published.resourceTypes.map((resourceType) => ({ name: resourceType.name, events: Option.fromUndefinedOr(resourceType.events) }))).toEqual([
      { name: "organization", events: Option.none() },
      {
        name: "repository",
        events: Option.some([
          {
            name: "pull_request.opened",
            description: "A pull request was opened against a repository.",
            payload: expectedEventPayload,
          },
          {
            name: "pull_request.synchronize",
            description: "A pull request branch was updated with new commits.",
            payload: expectedEventPayload,
          },
          {
            name: "push",
            description: "A branch of a repository moved: commits were pushed to it, or it was forced, made or deleted.",
            payload: {
              type: "object" as const,
              value: {
                repository: { fieldType: { type: "string" as const }, optional: false },
                branch: { fieldType: { type: "string" as const }, optional: false },
                defaultBranch: { fieldType: { type: "string" as const }, optional: false },
                before: { fieldType: { type: "string" as const }, optional: false },
                after: { fieldType: { type: "string" as const }, optional: false },
                forced: { fieldType: { type: "boolean" as const }, optional: false },
                deleted: { fieldType: { type: "boolean" as const }, optional: false },
              },
            },
          },
          {
            name: "pull_request.comment.created",
            description: "A conversation comment was posted on a pull request.",
            payload: {
              type: "object" as const,
              value: {
                repository: { fieldType: { type: "string" as const }, optional: false },
                prNumber: { fieldType: { type: "number" as const }, optional: false },
                commentId: { fieldType: { type: "string" as const }, optional: false },
                author: { fieldType: { type: "string" as const }, optional: false },
                url: { fieldType: { type: "string" as const }, optional: false },
              },
            },
          },
          {
            name: "pull_request.comment.reacted",
            description: "An account reacted to a comment the connection posted on a pull request.",
            payload: {
              type: "object" as const,
              value: {
                repository: { fieldType: { type: "string" as const }, optional: false },
                prNumber: { fieldType: { type: "number" as const }, optional: false },
                commentId: { fieldType: { type: "string" as const }, optional: false },
                reaction: {
                  fieldType: {
                    type: "union" as const,
                    value: ["+1", "-1", "laugh", "confused", "heart", "hooray", "rocket", "eyes"].map((value) => ({ type: "literal" as const, value })),
                  },
                  optional: false,
                },
                by: { fieldType: { type: "string" as const }, optional: false },
              },
            },
          },
        ]),
      },
      { name: "pullRequest", events: Option.none() },
    ]);

    expect(manifest.resourceTypes.map(({ name, permissionCapabilities }) => ({ name, permissionCapabilities }))).toEqual([
      { name: "organization", permissionCapabilities: Option.some(gitHost.resourceTypes.organization.permissionCapabilities) },
      { name: "repository", permissionCapabilities: Option.some(gitHost.resourceTypes.repository.permissionCapabilities) },
      { name: "pullRequest", permissionCapabilities: Option.some(gitHost.resourceTypes.pullRequest.permissionCapabilities) },
    ]);
    expect(published.resourceTypes.map((type) => ({ name: type.name, permissionCapabilities: Option.fromUndefinedOr(type.permissionCapabilities) }))).toEqual([
      { name: "organization", permissionCapabilities: Option.some(gitHost.resourceTypes.organization.permissionCapabilities) },
      { name: "repository", permissionCapabilities: Option.some(gitHost.resourceTypes.repository.permissionCapabilities) },
      { name: "pullRequest", permissionCapabilities: Option.some(gitHost.resourceTypes.pullRequest.permissionCapabilities) },
    ]);
  });

  test("validateResourceProvider succeeds directly on gitHost", () => {
    const validated = validateResourceProvider({ ...source, provider: gitHost, exportName: "gitHost" });
    expect(Result.isSuccess(validated)).toBe(true);
  });
});

describe("repository pull request events", () => {
  test("repository declares pull_request.opened and pull_request.synchronize with the expected Convex payload fields", () => {
    const { organization, repository, pullRequest } = gitHost.resourceTypes;

    expect(Object.keys(repository.events)).toEqual([
      "pull_request.opened",
      "pull_request.synchronize",
      "push",
      "pull_request.comment.created",
      "pull_request.comment.reacted",
    ]);
    expect(repository.events["pull_request.comment.created"]).toEqual({
      description: "A conversation comment was posted on a pull request.",
      payload: pullRequestCommentEventPayload,
    });
    expect(repository.events["pull_request.comment.reacted"]).toEqual({
      description: "An account reacted to a comment the connection posted on a pull request.",
      payload: pullRequestCommentReactionEventPayload,
    });
    expect(Object.keys(pullRequestCommentEventPayload.fields)).toEqual(["repository", "prNumber", "commentId", "author", "url"]);
    expect(Object.keys(pullRequestCommentReactionEventPayload.fields)).toEqual(["repository", "prNumber", "commentId", "reaction", "by"]);
    expect(repository.events.push).toEqual({
      description: "A branch of a repository moved: commits were pushed to it, or it was forced, made or deleted.",
      payload: pushEventPayload,
    });
    expect(Object.keys(pushEventPayload.fields)).toEqual(["repository", "branch", "defaultBranch", "before", "after", "forced", "deleted"]);
    for (const name of ["repository", "branch", "defaultBranch", "before", "after"] as const) expect(pushEventPayload.fields[name].kind).toBe("string");
    for (const name of ["forced", "deleted"] as const) expect(pushEventPayload.fields[name].kind).toBe("boolean");
    expect(repository.events["pull_request.opened"]).toEqual({
      description: "A pull request was opened against a repository.",
      payload: pullRequestEventPayload,
    });
    expect(repository.events["pull_request.synchronize"]).toEqual({
      description: "A pull request branch was updated with new commits.",
      payload: pullRequestEventPayload,
    });
    expect(Object.keys(pullRequestEventPayload.fields)).toEqual([
      "repository",
      "prNumber",
      "title",
      "author",
      "baseBranch",
      "headBranch",
      "headSha",
      "url",
      "labels",
      "draft",
    ]);
    expect(pullRequestEventPayload.fields.repository.kind).toBe("string");
    expect(pullRequestEventPayload.fields.prNumber.kind).toBe("float64");
    expect(pullRequestEventPayload.fields.title.kind).toBe("string");
    expect(pullRequestEventPayload.fields.author.kind).toBe("string");
    expect(pullRequestEventPayload.fields.baseBranch.kind).toBe("string");
    expect(pullRequestEventPayload.fields.headBranch.kind).toBe("string");
    expect(pullRequestEventPayload.fields.headSha.kind).toBe("string");
    expect(pullRequestEventPayload.fields.url.kind).toBe("string");
    expect(pullRequestEventPayload.fields.labels.kind).toBe("array");
    expect(pullRequestEventPayload.fields.labels.element.kind).toBe("string");
    expect(pullRequestEventPayload.fields.draft.kind).toBe("boolean");

    expect(organization.events).toEqual({});
    expect(pullRequest.events).toEqual({});
  });

  test("EventNamesOf and EventPayloadOf infer exact repository event names and payload types", () => {
    type RepositoryType = typeof gitHost.resourceTypes.repository;
    type ExpectedPayload = {
      repository: string;
      prNumber: number;
      title: string;
      author: string;
      baseBranch: string;
      headBranch: string;
      headSha: string;
      url: string;
      labels: Array<string>;
      draft: boolean;
    };

    expectTypeOf<EventNamesOf<RepositoryType>>().toEqualTypeOf<
      "pull_request.opened" | "pull_request.synchronize" | "push" | "pull_request.comment.created" | "pull_request.comment.reacted"
    >();
    expectTypeOf<EventPayloadOf<RepositoryType, "push">>().toEqualTypeOf<PushEventPayload>();
    expectTypeOf<EventPayloadOf<RepositoryType, "pull_request.comment.created">>().toEqualTypeOf<PullRequestCommentEventPayload>();
    expectTypeOf<PullRequestCommentEventPayload>().toEqualTypeOf<{ repository: string; prNumber: number; commentId: string; author: string; url: string }>();
    expectTypeOf<EventPayloadOf<RepositoryType, "pull_request.comment.reacted">>().toEqualTypeOf<PullRequestCommentReactionEventPayload>();
    expectTypeOf<PullRequestCommentReactionEventPayload["reaction"]>().toEqualTypeOf<
      "+1" | "-1" | "laugh" | "confused" | "heart" | "hooray" | "rocket" | "eyes"
    >();
    expectTypeOf<PushEventPayload>().toEqualTypeOf<{
      repository: string;
      branch: string;
      defaultBranch: string;
      before: string;
      after: string;
      forced: boolean;
      deleted: boolean;
    }>();
    expectTypeOf<EventPayloadOf<RepositoryType, "pull_request.opened">>().toEqualTypeOf<PullRequestEventPayload>();
    expectTypeOf<EventPayloadOf<RepositoryType, "pull_request.synchronize">>().toEqualTypeOf<PullRequestEventPayload>();
    expectTypeOf<PullRequestEventPayload>().toEqualTypeOf<ExpectedPayload>();
    expectTypeOf<EventNamesOf<typeof gitHost.resourceTypes.organization>>().toEqualTypeOf<never>();
    expectTypeOf<EventNamesOf<typeof gitHost.resourceTypes.pullRequest>>().toEqualTypeOf<never>();
  });
});

describe("protected initial commit validators and operations", () => {
  test("exports initialRepository, incompleteInitialProtection, and readyInitialRepository validators with expected fields", () => {
    const { repository } = gitHost.resourceTypes;

    expect(Object.keys(initialRepository.fields)).toEqual([
      "id",
      "immutableId",
      "ownerImmutableId",
      "organization",
      "name",
      "visibility",
      "defaultBranch",
      "initialDefaultBranch",
      "url",
    ]);
    for (const name of ["id", "immutableId", "ownerImmutableId", "organization", "name", "defaultBranch", "initialDefaultBranch", "url"] as const) {
      expect(initialRepository.fields[name].kind).toBe("string");
    }
    expect(initialRepository.fields.visibility.kind).toBe("union");

    expect(Object.keys(incompleteInitialProtection.fields)).toEqual(["status", "repository", "protected", "requireSignedCommits", "reason"]);
    expect(incompleteInitialProtection.fields.status).toMatchObject({ kind: "literal", value: "incompleteProtection" });
    expect(incompleteInitialProtection.fields.repository).toBe(initialRepository);
    expect(incompleteInitialProtection.fields.protected.kind).toBe("boolean");
    expect(incompleteInitialProtection.fields.requireSignedCommits.kind).toBe("boolean");
    expect(incompleteInitialProtection.fields.reason.kind).toBe("string");

    expect(Object.keys(readyInitialRepository.fields)).toEqual(["status", "resource", "commit"]);
    expect(readyInitialRepository.fields.status).toMatchObject({ kind: "literal", value: "ready" });
    expect(readyInitialRepository.fields.resource).toBe(repository.resource);
    expect(readyInitialRepository.fields.commit.kind).toBe("string");

    expect(Object.keys(repository.operations.prepareInitialRepository.args)).toEqual([
      "visibility",
      "defaultBranch",
      "requireSignedCommits",
      "expectedRepositoryImmutableId",
      "expectedOwnerImmutableId",
      "expectedCommit",
    ]);
    expect(Object.keys(repository.operations.completeInitialCommit.args)).toEqual([
      "repositoryImmutableId",
      "ownerImmutableId",
      "visibility",
      "defaultBranch",
      "commit",
      "requireSignedCommits",
    ]);
    for (const name of ["prepareInitialRepository", "completeInitialCommit"] as const) {
      expect(/^[a-z][A-Za-z0-9]*$/.test(name)).toBe(true);
    }
  });
});

describe("GitHostComponentApi and GitHostPipelineIdentity", () => {
  test("type-checks component modules, operations, and pipeline identity", () => {
    type Api = GitHostComponentApi;
    type StandardFunction = "create" | "get" | "list" | "update" | "remove";
    type RepositoryOperation =
      | "archiveLink"
      | "checkRuns"
      | "defaultBranchHead"
      | "sourceWriteAccess"
      | "dispatchLockPreparation"
      | "commitSource"
      | "pullRequestConversation"
      | "replyToPullRequest"
      | "editPullRequestComment"
      | "reactToPullRequestComment"
      | "accountPermission"
      | "prepareInitialRepository"
      | "completeInitialCommit";
    type PullRequestOperation = "files" | "comment" | "merge";
    type OrganizationOperation = "sourceToken" | "revokeToken";
    type FoundRepository = Extract<FunctionReturnType<Api["repositories"]["get"]>, { status: "found" }>["resource"];
    type FoundPullRequest = Extract<FunctionReturnType<Api["pullRequests"]["get"]>, { status: "found" }>["resource"];

    expectTypeOf<keyof Api>().toEqualTypeOf<"connection" | "organizations" | "repositories" | "pullRequests">();
    expectTypeOf<keyof Api["repositories"]>().toEqualTypeOf<StandardFunction | RepositoryOperation>();
    expectTypeOf<keyof Api["pullRequests"]>().toEqualTypeOf<StandardFunction | PullRequestOperation>();
    expectTypeOf<keyof Api["organizations"]>().toEqualTypeOf<StandardFunction | OrganizationOperation>();
    expectTypeOf<FunctionReturnType<Api["organizations"]["sourceToken"]>>().toEqualTypeOf<
      | { status: "issued"; token: string; expiresAt: number; account: { login: string; email: string } }
      | { status: "missing" }
      | { status: "refused"; reason: string }
    >();
    expectTypeOf<FunctionArgs<Api["organizations"]["revokeToken"]>["accessToken"]>().toEqualTypeOf<string>();
    expectTypeOf<FunctionArgs<Api["repositories"]["checkRuns"]>["ref"]>().toEqualTypeOf<string>();
    // A call may leave out `pin` and `deletions`: an object without them is the arguments' own.
    type HeadArgs = Pick<FunctionArgs<Api["repositories"]["defaultBranchHead"]>, "pin">;
    expectTypeOf<Record<never, never>>().toExtend<HeadArgs>();
    expectTypeOf<Required<HeadArgs>>().toEqualTypeOf<{ pin: { repositoryImmutableId: string; ownerImmutableId: string } }>();
    expectTypeOf<FunctionReturnType<Api["repositories"]["defaultBranchHead"]>>().toEqualTypeOf<
      { status: "found"; branch: string; headCommit: string } | { status: "missing" } | { status: "refused"; reason: string }
    >();
    type CommitChanges = Pick<FunctionArgs<Api["repositories"]["commitSource"]>, "files" | "deletions">;
    expectTypeOf<{ files: Array<{ path: string; contents: string }> }>().toExtend<CommitChanges>();
    expectTypeOf<Required<CommitChanges>>().toEqualTypeOf<{ files: Array<{ path: string; contents: string }>; deletions: Array<{ path: string }> }>();

    expectTypeOf<InitialRepository>().toEqualTypeOf<{
      id: string;
      immutableId: string;
      ownerImmutableId: string;
      organization: string;
      name: string;
      visibility: "public" | "private";
      defaultBranch: string;
      initialDefaultBranch: string;
      url: string;
    }>();
    expectTypeOf<IncompleteInitialProtection>().toEqualTypeOf<{
      status: "incompleteProtection";
      repository: InitialRepository;
      protected: boolean;
      requireSignedCommits: boolean;
      reason: string;
    }>();
    expectTypeOf<ReadyInitialRepository>().toEqualTypeOf<{
      status: "ready";
      resource: FoundRepository;
      commit: string;
    }>();

    type PrepareArgs = Pick<
      FunctionArgs<Api["repositories"]["prepareInitialRepository"]>,
      "id" | "visibility" | "defaultBranch" | "requireSignedCommits" | "expectedRepositoryImmutableId" | "expectedOwnerImmutableId" | "expectedCommit"
    >;
    expectTypeOf<{ id: string; visibility: "private"; defaultBranch: string }>().toExtend<PrepareArgs>();
    expectTypeOf<Required<PrepareArgs>>().toEqualTypeOf<{
      id: string;
      visibility: "public" | "private";
      defaultBranch: string;
      requireSignedCommits: boolean;
      expectedRepositoryImmutableId: string;
      expectedOwnerImmutableId: string;
      expectedCommit: string;
    }>();
    expectTypeOf<FunctionReturnType<Api["repositories"]["prepareInitialRepository"]>>().toEqualTypeOf<
      | { status: "awaitingInitialCommit"; repository: InitialRepository }
      | ReadyInitialRepository
      | IncompleteInitialProtection
      | { status: "inProgress"; retryAfterSeconds: number }
      | { status: "refused"; reason: string }
    >();

    type CompleteArgs = Pick<
      FunctionArgs<Api["repositories"]["completeInitialCommit"]>,
      "id" | "repositoryImmutableId" | "ownerImmutableId" | "visibility" | "defaultBranch" | "commit" | "requireSignedCommits"
    >;
    expectTypeOf<{
      id: string;
      repositoryImmutableId: string;
      ownerImmutableId: string;
      visibility: "private";
      defaultBranch: string;
      commit: string;
    }>().toExtend<CompleteArgs>();
    expectTypeOf<Required<CompleteArgs>>().toEqualTypeOf<{
      id: string;
      repositoryImmutableId: string;
      ownerImmutableId: string;
      visibility: "public" | "private";
      defaultBranch: string;
      commit: string;
      requireSignedCommits: boolean;
    }>();
    expectTypeOf<FunctionReturnType<Api["repositories"]["completeInitialCommit"]>>().toEqualTypeOf<
      ReadyInitialRepository | IncompleteInitialProtection | { status: "missing" } | { status: "refused"; reason: string }
    >();

    expectTypeOf<FoundPullRequest["state"]>().toEqualTypeOf<"open" | "closed" | "merged">();
    expectTypeOf<FoundPullRequest["author"]>().toEqualTypeOf<FoundPullRequest["body"]>();
    expectTypeOf<FoundPullRequest["labels"]>().toEqualTypeOf<Array<string>>();
    type MergeOptions = Pick<FunctionArgs<Api["pullRequests"]["merge"]>, "expectedHeadCommit" | "method" | "commitTitle" | "commitMessage">;
    expectTypeOf<{ expectedHeadCommit: string }>().toExtend<MergeOptions>();
    expectTypeOf<Required<MergeOptions>>().toEqualTypeOf<{
      expectedHeadCommit: string;
      method: "merge" | "squash" | "rebase";
      commitTitle: string;
      commitMessage: string;
    }>();
    expectTypeOf<FunctionReturnType<Api["pullRequests"]["merge"]>>().toEqualTypeOf<
      | { status: "merged"; commit: string }
      | { status: "conflict"; reason: string }
      | { status: "notMergeable"; reason: string }
      | { status: "missing" }
      | { status: "refused"; reason: string }
    >();
    expectTypeOf<FunctionReturnType<Api["pullRequests"]["comment"]>>().toEqualTypeOf<
      { status: "commented"; commentId: string; url: string } | { status: "missing" } | { status: "refused"; reason: string }
    >();

    const identity: GitHostPipelineIdentity = {
      issuer: "https://token.actions.githubusercontent.com",
      jwksUrl: "https://token.actions.githubusercontent.com/.well-known/jwks",
      claims: {
        repository: "repository",
        repositoryId: "repository_id",
        repositoryOwnerId: "repository_owner_id",
        workflowRef: "workflow_ref",
        jobWorkflowRef: "job_workflow_ref",
        ref: "ref",
        refProtected: "ref_protected",
        eventName: "event_name",
        runnerEnvironment: "runner_environment",
        environment: "environment",
      },
    };
    expect(identity.issuer).toBe("https://token.actions.githubusercontent.com");
  });
});

describe("what a grant on a git host is checked against", () => {
  const { organization, repository, pullRequest } = gitHost.resourceTypes;
  const acme = { id: "acme", reach: "acme", parts: { organization: "Acme" } };
  const site = { id: "acme/site", reach: "acme", parts: { organization: "Acme", name: "Site" } };
  const pull = { id: "acme/site/12", reach: "acme", parts: { organization: "Acme", repository: "Site", number: "12" } };
  const newRepository = { visibility: "private" as const, defaultBranch: "main" };
  const newPull = { head: "fix", base: "main", title: "Fix", body: "", draft: false };

  const badOrganizations = ["", "*", "..", "-acme", "ac_me", "ac me", "acme/site", "a".repeat(40)];
  const badRepositories = ["", "*", ".", "..", "a/b", "si te", "si%74e", "a?b", "a#b", "a".repeat(101)];

  test("the parts of an id give the same id back", () => {
    expect(organization.id.parseId("Acme")).toEqual(Option.some(acme));
    expect(organization.id.fromParts(acme.parts)).toEqual(Option.some(acme));
    expect(repository.id.parseId("Acme/Site")).toEqual(Option.some(site));
    expect(repository.id.fromParts(site.parts)).toEqual(Option.some(site));
    expect(pullRequest.id.parseId("Acme/Site/12")).toEqual(Option.some(pull));
    expect(pullRequest.id.fromParts(pull.parts)).toEqual(Option.some(pull));
  });

  test("an id the host can't have is refused", () => {
    for (const name of badOrganizations) {
      expect(organization.id.parseId(name)).toEqual(Option.none());
      expect(repository.id.parseId(`${name}/site`)).toEqual(Option.none());
      expect(pullRequest.id.parseId(`${name}/site/12`)).toEqual(Option.none());
    }
    for (const name of badRepositories) {
      expect(repository.id.parseId(`acme/${name}`)).toEqual(Option.none());
      expect(pullRequest.id.parseId(`acme/${name}/12`)).toEqual(Option.none());
    }
    for (const number of ["", "*", "0", "012", "-1", "1.5", "12345678901", "12/files"]) {
      expect(pullRequest.id.parseId(`acme/site/${number}`)).toEqual(Option.none());
    }
    expect(pullRequest.id.parseId("acme/site")).toEqual(Option.none());
  });

  test("an organization is created at the name that was checked, and listed with every other", () => {
    expect(organization.createdIn.id).toBe(organization.id);
    expect(organization.createdIn.readId({ name: "Acme" })).toEqual(Option.some(acme));
    expect(organization.createdIn.write({ name: "other" }, acme)).toEqual({ name: "Acme" });
    for (const name of badOrganizations) expect(organization.createdIn.readId({ name })).toEqual(Option.none());
    expect(organization.listedIn).toBe("everything");
    expect(organization.idAfterChanges(acme, {})).toBe("unchanged");
  });

  test("a repository is created at the id that was checked, and listed under the organization that was", () => {
    const { createdIn } = repository;
    expect(createdIn.id).toBe(repository.id);
    expect(createdIn.readId({ organization: "Acme", name: "Site", ...newRepository })).toEqual(Option.some(site));
    expect(createdIn.write({ organization: "other", name: "other", ...newRepository }, site)).toEqual({ organization: "Acme", name: "Site", ...newRepository });
    for (const name of badOrganizations) expect(createdIn.readId({ organization: name, name: "site", ...newRepository })).toEqual(Option.none());
    for (const name of badRepositories) expect(createdIn.readId({ organization: "acme", name, ...newRepository })).toEqual(Option.none());

    const listedIn = placeListed(repository.listedIn);
    expect(listedIn.id).toBe(organization.id);
    expect(listedIn.readId({ organization: "Acme" })).toEqual(Option.some(acme));
    expect(listedIn.write({ organization: "other" }, acme)).toEqual({ organization: "Acme" });
    for (const name of badOrganizations) expect(listedIn.readId({ organization: name })).toEqual(Option.none());
  });

  test("signed commits are optional on create and read, and updates can only require them", () => {
    const optionalBoolean = { kind: "boolean", isOptional: "optional" };
    expect(repository.spec.fields.requireSignedCommits).toMatchObject(optionalBoolean);
    expect(repository.resource.fields.requireSignedCommits).toMatchObject(optionalBoolean);
    expect(repository.changes.fields.requireSignedCommits).toMatchObject({ kind: "literal", value: true, isOptional: "optional" });
    expect(repository.idAfterChanges(site, { requireSignedCommits: true })).toBe("unchanged");
  });

  test.each([{ requireSignedCommits: true }, { requireSignedCommits: false }])("keeps requireSignedCommits=$requireSignedCommits on create", (policy) => {
    const spec = { organization: "other", name: "other", ...newRepository, ...policy };
    expect(repository.createdIn.write(spec, site)).toEqual({ ...spec, ...site.parts });
  });

  test("a rename is decided on the repository's new id too", () => {
    const docs = { id: "acme/docs", reach: "acme", parts: { organization: "Acme", name: "Docs" } };
    expect(repository.idAfterChanges(site, { name: "Docs" })).toEqual(Option.some(docs));
    expect(repository.idAfterChanges(site, { name: "Site", visibility: "public" })).toEqual(Option.some(site));
    expect(repository.idAfterChanges(site, {})).toBe("unchanged");
    expect(repository.idAfterChanges(site, { visibility: "public", protected: true })).toBe("unchanged");
  });

  test.each(badRepositories)("a rename to %p, a name no repository can have, is refused and never taken for no rename", (name) => {
    expect(repository.idAfterChanges(site, { name })).toEqual(Option.none());
  });

  test("a pull request is opened in, and pull requests are listed under, the repository that was checked", () => {
    const { createdIn } = pullRequest;
    const listedIn = placeListed(pullRequest.listedIn);
    expect(createdIn.id).toBe(repository.id);
    expect(createdIn.readId({ organization: "Acme", repository: "Site", ...newPull })).toEqual(Option.some(site));
    expect(createdIn.write({ organization: "other", repository: "other", ...newPull }, site)).toEqual({ organization: "Acme", repository: "Site", ...newPull });
    expect(listedIn.id).toBe(repository.id);
    expect(listedIn.readId({ organization: "Acme", repository: "Site" })).toEqual(Option.some(site));
    expect(listedIn.readId({ organization: "Acme", repository: "Site", head: "fix" })).toEqual(Option.some(site));
    expect(listedIn.write({ organization: "other", repository: "other", head: "fix" }, site)).toEqual({
      organization: "Acme",
      repository: "Site",
      head: "fix",
    });
    for (const name of badOrganizations) {
      expect(createdIn.readId({ organization: name, repository: "site", ...newPull })).toEqual(Option.none());
      expect(listedIn.readId({ organization: name, repository: "site" })).toEqual(Option.none());
    }
    for (const name of badRepositories) {
      expect(createdIn.readId({ organization: "acme", repository: name, ...newPull })).toEqual(Option.none());
      expect(listedIn.readId({ organization: "acme", repository: name })).toEqual(Option.none());
    }
    expect(pullRequest.idAfterChanges(pull, { title: "Other", state: "closed" })).toBe("unchanged");
  });

  test("each function needs its permission", () => {
    expect(organization.permissions).toEqual(["read", "administer", "write-source"]);
    expect(organization.requires).toEqual({ create: "administer", get: "read", list: "read", update: "administer", remove: "administer" });
    expect(repository.permissions).toEqual(["read", "provision", "administer", "write-source", "comment"]);
    expect(repository.requires).toEqual({ create: "provision", get: "read", list: "read", update: "administer", remove: "administer" });
    expect(pullRequest.permissions).toEqual(["read", "write-source", "comment", "merge"]);
    expect(pullRequest.requires).toEqual({ create: "write-source", get: "read", list: "read", update: "write-source", remove: "write-source" });
  });

  test("every resource type declares non-empty permissionCapabilities covering all of its permissions", () => {
    for (const resourceType of Object.values(gitHost.resourceTypes)) {
      const capabilities: Readonly<Record<string, ReadonlyArray<string>>> = resourceType.permissionCapabilities;
      const entries = Object.entries(capabilities);
      expect(entries.map(([permission]) => permission)).toEqual([...resourceType.permissions]);
      for (const [, bullets] of entries) {
        expect(bullets.length).toBeGreaterThan(0);
        for (const bullet of bullets) expect(bullet.trim().length).toBeGreaterThan(0);
      }
    }

    expect(organization.permissionCapabilities).toEqual({
      read: ["Read organization details", "List organizations"],
      administer: ["Create organizations", "Update organizations", "Delete organizations"],
      "write-source": [
        "Get a token, good for at most an hour, that pushes branches and opens pull requests and issues in every repository of the organization",
        "Revoke such a token before it expires",
      ],
    });
    expect(repository.permissionCapabilities).toEqual({
      read: [
        "Read repository details and list repositories",
        "Read the default branch head commit and download source archives",
        "Read check runs for branches, tags, and commits",
        "Check whether the connected account has write access to repository source",
        "Read the conversation comments and reactions of the repository's pull requests",
        "Read an account's role on the repository",
      ],
      provision: ["Create repositories with a protected default branch"],
      administer: ["Rename repositories and change their visibility", "Enable default branch protection and signed commits", "Delete repositories"],
      "write-source": ["Commit file additions, updates, and deletions to a branch", "Dispatch lock-preparation workflow runs"],
      comment: [
        "Post conversation comments on the repository's pull requests, once per key",
        "Edit comments the connected account posted",
        "Add and remove the connected account's reactions on pull request comments",
      ],
    });
    expect(pullRequest.permissionCapabilities).toEqual({
      read: ["Read pull request details and list open pull requests", "Read changed files and diffs for a pull request"],
      "write-source": ["Open new pull requests", "Edit pull request titles and descriptions", "Close and reopen pull requests without merging"],
      comment: ["Post conversation comments on pull requests"],
      merge: ["Merge pull requests under repository branch protection and check policies"],
    });
  });

  test("only a repository's source writes are pinned to its immutable id, and its reads stay on its name", () => {
    expect(repository.pinnedPermissions).toEqual(["write-source"]);
    expect(Object.keys(repository.resource.fields)).toContain("immutableId");
    expect(organization.pinnedPermissions).toEqual([]);
    // A pull request has no immutable id, so its comment and merge grants stay on its name too.
    expect(pullRequest.pinnedPermissions).toEqual([]);
    expect(Object.keys(pullRequest.resource.fields)).not.toContain("immutableId");
  });

  test("each operation declares its permission, authorization target, and idArguments", () => {
    const repositoryDefinitions: Readonly<Record<string, OperationDefinition>> = repository.operations;
    expect(
      Object.entries(repositoryDefinitions).map(([name, { requires, authorizeOn, idArguments }]) => ({ name, requires, authorizeOn, idArguments })),
    ).toEqual([
      { name: "archiveLink", requires: "read", authorizeOn: "resource", idArguments: [] },
      { name: "checkRuns", requires: "read", authorizeOn: "resource", idArguments: [] },
      { name: "defaultBranchHead", requires: "read", authorizeOn: "resource", idArguments: [] },
      { name: "sourceWriteAccess", requires: "read", authorizeOn: "resource", idArguments: [] },
      { name: "dispatchLockPreparation", requires: "write-source", authorizeOn: "resource", idArguments: [] },
      { name: "commitSource", requires: "write-source", authorizeOn: "resource", idArguments: [] },
      { name: "pullRequestConversation", requires: "read", authorizeOn: "resource", idArguments: [] },
      { name: "replyToPullRequest", requires: "comment", authorizeOn: "resource", idArguments: [] },
      { name: "editPullRequestComment", requires: "comment", authorizeOn: "resource", idArguments: [] },
      { name: "reactToPullRequestComment", requires: "comment", authorizeOn: "resource", idArguments: [] },
      { name: "accountPermission", requires: "read", authorizeOn: "resource", idArguments: [] },
      { name: "prepareInitialRepository", requires: "provision", authorizeOn: "createdIn", idArguments: [] },
      { name: "completeInitialCommit", requires: "provision", authorizeOn: "createdIn", idArguments: [] },
    ]);
    const pullRequestDefinitions: Readonly<Record<string, OperationDefinition>> = pullRequest.operations;
    expect(
      Object.entries(pullRequestDefinitions).map(([name, { requires, authorizeOn, idArguments }]) => ({ name, requires, authorizeOn, idArguments })),
    ).toEqual([
      { name: "files", requires: "read", authorizeOn: "resource", idArguments: [] },
      { name: "comment", requires: "comment", authorizeOn: "resource", idArguments: [] },
      { name: "merge", requires: "merge", authorizeOn: "resource", idArguments: [] },
    ]);
    const organizationDefinitions: Readonly<Record<string, OperationDefinition>> = organization.operations;
    expect(
      Object.entries(organizationDefinitions).map(([name, { requires, authorizeOn, idArguments, args }]) => ({
        name,
        requires,
        authorizeOn,
        idArguments,
        args: Object.keys(args),
      })),
    ).toEqual([
      { name: "sourceToken", requires: "write-source", authorizeOn: "resource", idArguments: [], args: [] },
      { name: "revokeToken", requires: "write-source", authorizeOn: "resource", idArguments: [], args: ["accessToken"] },
    ]);
  });
});
