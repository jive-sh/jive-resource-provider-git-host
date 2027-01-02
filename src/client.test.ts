import { expect, test } from "bun:test";
import { Effect, Option, Predicate, Redacted, Result, Schema } from "effect";
import { refused, serializeValidator, type SerializedValidator } from "jive-abstract-resource-provider";
import {
  commitSourceArguments,
  gitHost,
  gitHostClient,
  gitHostOrganizationClient,
  gitHostPullRequestClient,
  type CiArtifactLinkAnswer,
  type CiArtifactsAnswer,
  type CompareCommitsAnswer,
} from "./index";

/** What a connector answers, as JSON writes it: a null where a client has none. */
const parseAnswer = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));
const pin = { repositoryImmutableId: "1296269", ownerImmutableId: "1" };
const head = "f085c979c0f1c2f4fabed816cc5bf7538db2da75";

/** A client whose one call is checked against `expected` and answered with `answer`. */
const answering = (maybeExpected: Option.Option<unknown>, answer: unknown) =>
  gitHostClient(
    {
      *call(input) {
        if (Option.isSome(maybeExpected)) expect<unknown>(input).toStrictEqual(maybeExpected.value);
        return answer;
      },
    },
    "skills",
  );
const run = <A, E>(body: () => Effect.fn.Return<A, E>) => Effect.runPromise(Effect.result(Effect.gen(body)));

const repository = {
  id: "acme/skills",
  immutableId: "1296269",
  ownerImmutableId: "1",
  organization: "acme",
  name: "skills",
  visibility: "private" as const,
  defaultBranch: "main",
  protected: true,
  url: "https://github.com/acme/skills",
};

test.each([
  { name: "requires signed commits", resource: { ...repository, requireSignedCommits: true } },
  { name: "allows unsigned commits", resource: { ...repository, requireSignedCommits: false } },
  { name: "omits the signature policy", resource: repository },
])("reads the bound repository and its immutable ids when the connector $name", async ({ resource }) => {
  const client = answering(Option.some({ resource: "skills", module: "repositories", function: "get", args: {} }), { status: "found", resource });
  expect(await run(() => client.get())).toStrictEqual(Result.succeed({ status: "found", resource }));
});

test("reads the default branch's head with a pin only when one is given", async () => {
  const found = { status: "found" as const, branch: "main", headCommit: head };
  const unpinned = answering(Option.some({ resource: "skills", module: "repositories", function: "defaultBranchHead", args: {} }), found);
  expect(await run(() => unpinned.defaultBranchHead(Option.none()))).toEqual(Result.succeed(found));
  const pinned = answering(Option.some({ resource: "skills", module: "repositories", function: "defaultBranchHead", args: { pin } }), found);
  expect(await run(() => pinned.defaultBranchHead(Option.some(pin)))).toEqual(Result.succeed(found));
});

test("asks for the tree at a commit and answers when its address expires, none for one without an end", async () => {
  const maybeExpected = Option.some({ resource: "skills", module: "repositories", function: "archiveLink", args: { ref: head } });
  const url = "https://codeload.github.com/acme/skills/legacy.tar.gz/" + head + "?token=t";
  const expiring = answering(maybeExpected, parseAnswer(`{"status":"issued","url":"${url}","expiresAt":1900000000000}`));
  expect(await run(() => expiring.archiveLink(head, Option.none()))).toEqual(
    Result.succeed({ status: "issued", url, maybeExpiresAt: Option.some(1900000000000) }),
  );
  const lasting = answering(Option.none(), parseAnswer(`{"status":"issued","url":"${url}","expiresAt":null}`));
  expect(await run(() => lasting.archiveLink(head, Option.none()))).toEqual(Result.succeed({ status: "issued", url, maybeExpiresAt: Option.none() }));
});

test("rejects an archive address that isn't https", async () => {
  const client = answering(Option.none(), parseAnswer('{"status":"issued","url":"http://codeload.github.com/x","expiresAt":null}'));
  expect(Result.isFailure(await run(() => client.archiveLink(head, Option.none())))).toBe(true);
});

/** Every byte value, so that the encoding is shown to carry binary content and not only text. */
const everyByte = Uint8Array.from({ length: 256 }, (_, index) => index);

test("commits each file base64-encoded and each deletion by its path, on the pinned repository and the head it was built on", async () => {
  const input = {
    pin,
    branch: "main",
    expectedHead: head,
    title: "Install a change",
    files: [{ path: "guide/SKILL.md", bytes: everyByte }],
    deletions: [{ path: "guide/old.md" }],
  };
  const args = {
    repositoryImmutableId: "1296269",
    ownerImmutableId: "1",
    branch: "main",
    expectedHead: head,
    title: "Install a change",
    files: [{ path: "guide/SKILL.md", contents: Buffer.from(everyByte).toString("base64") }],
    deletions: [{ path: "guide/old.md" }],
  };
  expect(commitSourceArguments(input)).toStrictEqual(args);
  const client = answering(Option.some({ resource: "skills", module: "repositories", function: "commitSource", args }), {
    status: "committed",
    commit: "9b1e2c4",
  });
  expect(await run(() => client.commitSource(input))).toEqual(Result.succeed({ status: "committed", commit: "9b1e2c4" }));
});

test.each([
  { name: "a conflict", answer: { status: "conflict" } },
  { name: "a missing repository", answer: { status: "missing" } },
  { name: "a refusal", answer: { status: "refused", reason: "a deletion names a path the branch doesn't have" } },
])("answers $name as the connector gave it", async ({ answer }) => {
  const client = answering(Option.none(), answer);
  const input = { pin, branch: "main", expectedHead: head, title: "t", files: [], deletions: [{ path: "a.md" }] };
  expect(await run(() => client.commitSource(input))).toEqual(Result.succeed(answer));
});

test.each([
  { name: "a commit answer without its commit", operation: "commitSource", answer: { status: "committed" } },
  { name: "a head answer without its commit", operation: "defaultBranchHead", answer: { status: "found", branch: "main" } },
  { name: "a repository answer without its immutable id", operation: "get", answer: { status: "found", resource: { id: "acme/skills" } } },
  { name: "a non-boolean signature policy", operation: "get", answer: { status: "found", resource: { ...repository, requireSignedCommits: "true" } } },
])("rejects $name", async ({ operation, answer }) => {
  const client = answering(Option.none(), answer);
  const calls: Readonly<Record<string, () => Effect.Effect<Result.Result<unknown, unknown>>>> = {
    commitSource: () => Effect.result(Effect.gen(() => client.commitSource({ pin, branch: "main", expectedHead: head, title: "t", files: [], deletions: [] }))),
    defaultBranchHead: () => Effect.result(Effect.gen(() => client.defaultBranchHead(Option.none()))),
    get: () => Effect.result(Effect.gen(() => client.get())),
  };
  const result = await Effect.runPromise(Option.getOrThrow(Option.fromUndefinedOr(calls[operation]))());
  expect(Result.isFailure(result) && result.failure).toMatchObject({ _tag: "InvalidGitHostAnswer", operation });
});

test("reads check runs with optional pin and decodes null fields as Option", async () => {
  const client = answering(
    Option.some({ resource: "skills", module: "repositories", function: "checkRuns", args: { ref: head, pin } }),
    parseAnswer('{"status":"found","runs":[{"name":"ci","status":"completed","conclusion":"success","title":null,"summary":"ok"}]}'),
  );
  expect(await run(() => client.checkRuns(head, Option.some(pin)))).toEqual(
    Result.succeed({
      status: "found",
      runs: [{ name: "ci", status: "completed", maybeConclusion: Option.some("success"), maybeTitle: Option.none(), maybeSummary: Option.some("ok") }],
    }),
  );
});

const answeringPr = (maybeExpected: Option.Option<unknown>, answer: unknown) =>
  gitHostPullRequestClient(
    {
      *call(input) {
        if (Option.isSome(maybeExpected)) expect<unknown>(input).toStrictEqual(maybeExpected.value);
        return answer;
      },
    },
    "pr",
  );

test("reads a pull request, its files, posts a comment, and merges with expectedHeadCommit", async () => {
  const prAnswer = parseAnswer(
    `{"status":"found","resource":{"id":"acme/site/12","organization":"acme","repository":"site","number":12,"title":"Bump effect","body":null,"state":"open","draft":false,"head":"renovate/effect","headCommit":"${head}","base":"main","author":"renovate[bot]","labels":["dependencies"],"url":"https://github.com/acme/site/pull/12"}}`,
  );
  const prClient = answeringPr(Option.some({ resource: "pr", module: "pullRequests", function: "get", args: {} }), prAnswer);
  expect(await run(() => prClient.get())).toEqual(
    Result.succeed({
      status: "found",
      resource: {
        id: "acme/site/12",
        organization: "acme",
        repository: "site",
        number: 12,
        title: "Bump effect",
        maybeBody: Option.none(),
        state: "open",
        draft: false,
        head: "renovate/effect",
        headCommit: head,
        base: "main",
        maybeAuthor: Option.some("renovate[bot]"),
        labels: ["dependencies"],
        url: "https://github.com/acme/site/pull/12",
      },
    }),
  );

  const filesClient = answeringPr(
    Option.some({ resource: "pr", module: "pullRequests", function: "files", args: {} }),
    parseAnswer(
      `{"status":"found","headCommit":"${head}","files":[{"path":"package.json","status":"modified","additions":1,"deletions":1,"changes":2,"patch":"@@ -1 +1 @@","previousPath":null}]}`,
    ),
  );
  expect(await run(() => filesClient.files())).toEqual(
    Result.succeed({
      status: "found",
      headCommit: head,
      files: [
        {
          path: "package.json",
          status: "modified",
          additions: 1,
          deletions: 1,
          changes: 2,
          maybePatch: Option.some("@@ -1 +1 @@"),
          maybePreviousPath: Option.none(),
        },
      ],
    }),
  );

  const commentClient = answeringPr(Option.some({ resource: "pr", module: "pullRequests", function: "comment", args: { body: "Needs manual review" } }), {
    status: "commented",
    commentId: "77",
    url: "https://github.com/acme/site/pull/12#issuecomment-77",
  });
  expect(await run(() => commentClient.comment("Needs manual review"))).toEqual(
    Result.succeed({ status: "commented", commentId: "77", url: "https://github.com/acme/site/pull/12#issuecomment-77" }),
  );

  const mergeClient = answeringPr(
    Option.some({
      resource: "pr",
      module: "pullRequests",
      function: "merge",
      args: { expectedHeadCommit: head, method: "squash", commitTitle: "Bump effect (#12)" },
    }),
    { status: "merged", commit: "9".repeat(40) },
  );
  expect(
    await run(() =>
      mergeClient.merge({
        expectedHeadCommit: head,
        maybeMethod: Option.some("squash"),
        maybeCommitTitle: Option.some("Bump effect (#12)"),
        maybeCommitMessage: Option.none(),
      }),
    ),
  ).toEqual(Result.succeed({ status: "merged", commit: "9".repeat(40) }));

  for (const answer of [
    { status: "conflict", reason: "Head branch was modified" },
    { status: "notMergeable", reason: "Required status check is expected" },
    { status: "missing" },
    { status: "refused", reason: "no grant" },
  ] as const) {
    const client = answeringPr(Option.none(), answer);
    expect(
      await run(() =>
        client.merge({
          expectedHeadCommit: head,
          maybeMethod: Option.none(),
          maybeCommitTitle: Option.none(),
          maybeCommitMessage: Option.none(),
        }),
      ),
    ).toEqual(Result.succeed(answer));
  }
});

const answeringOrganization = (maybeExpected: Option.Option<unknown>, answer: unknown) =>
  gitHostOrganizationClient(
    {
      *call(input) {
        if (Option.isSome(maybeExpected)) expect<unknown>(input).toStrictEqual(maybeExpected.value);
        return answer;
      },
    },
    "organization",
  );

const sourceToken = "ghs_16C7e42F292c6912E7710c838347Ae178B4a";
const account = { login: "helper[bot]", email: "41898282+helper[bot]@users.noreply.github.com" };

test("asks for a source token with no arguments and holds the token it answers as Redacted", async () => {
  const client = answeringOrganization(Option.some({ resource: "organization", module: "organizations", function: "sourceToken", args: {} }), {
    status: "issued",
    token: sourceToken,
    expiresAt: 1900000000000,
    account,
  });
  const answer = Result.getOrThrow(await run(() => client.sourceToken()));
  if (answer.status !== "issued") throw new Error(`expected a token, got ${answer.status}`);
  expect(Redacted.value(answer.token)).toBe(sourceToken);
  expect({ ...answer, token: "token" }).toEqual({ status: "issued", token: "token", expiresAt: 1900000000000, account });
  // Whatever prints the answer prints no token.
  expect(String(answer.token)).not.toContain(sourceToken);
});

test.each([
  { name: "a missing organization", answer: { status: "missing" } },
  { name: "a refusal", answer: { status: "refused", reason: "GitHub makes no narrower credential from this sign-in" } },
])("answers $name as the connector gave it", async ({ answer }) => {
  expect(await run(() => answeringOrganization(Option.none(), answer).sourceToken())).toEqual(Result.succeed(answer));
});

test.each([
  { name: "a token answer without its expiry", answer: { status: "issued", token: sourceToken, account } },
  { name: "a token answer without its account", answer: { status: "issued", token: sourceToken, expiresAt: 1900000000000 } },
  { name: "an expiry that is no time", answer: { status: "issued", token: sourceToken, expiresAt: Number.NaN, account } },
])("rejects $name", async ({ answer }) => {
  const result = await run(() => answeringOrganization(Option.none(), answer).sourceToken());
  expect(Result.isFailure(result) && result.failure).toMatchObject({ _tag: "InvalidGitHostAnswer", operation: "sourceToken" });
});

test("gives a token back by sending it as accessToken, and answers revoked or the refusal", async () => {
  const client = answeringOrganization(
    Option.some({ resource: "organization", module: "organizations", function: "revokeToken", args: { accessToken: sourceToken } }),
    { status: "revoked" },
  );
  expect(await run(() => client.revokeToken(Redacted.make(sourceToken)))).toEqual(Result.succeed({ status: "revoked" }));
  const refused = { status: "refused", reason: "that is the connection's own credential" } as const;
  expect(await run(() => answeringOrganization(Option.none(), refused).revokeToken(Redacted.make(sourceToken)))).toEqual(Result.succeed(refused));
});

test("reads a pull request's conversation with who reacted how, and decodes every null as none", async () => {
  const conversation = parseAnswer(
    `{"status":"found","pullRequest":{"number":12,"title":"Fix links","body":null,"state":"open","url":"https://github.com/acme/skills/pull/12"},"account":{"login":"jive-acme"},"comments":[{"id":"901","author":"ana","body":"@clanker why?","createdAt":1,"updatedAt":1,"url":"https://github.com/acme/skills/pull/12#issuecomment-901","byConnection":false,"key":null,"reactions":[{"reaction":"eyes","by":"jive-acme"}]},{"id":"902","author":null,"body":"gone","createdAt":2,"updatedAt":3,"url":"https://github.com/acme/skills/pull/12#issuecomment-902","byConnection":false,"key":null,"reactions":[{"reaction":"+1","by":null}]}]}`,
  );
  const client = answering(
    Option.some({ resource: "skills", module: "repositories", function: "pullRequestConversation", args: { number: 12 } }),
    conversation,
  );
  expect(await run(() => client.pullRequestConversation(12))).toEqual(
    Result.succeed({
      status: "found",
      pullRequest: { number: 12, title: "Fix links", maybeBody: Option.none(), state: "open", url: "https://github.com/acme/skills/pull/12" },
      account: { login: "jive-acme" },
      comments: [
        {
          id: "901",
          maybeAuthor: Option.some("ana"),
          body: "@clanker why?",
          createdAt: 1,
          updatedAt: 1,
          url: "https://github.com/acme/skills/pull/12#issuecomment-901",
          byConnection: false,
          maybeKey: Option.none(),
          reactions: [{ reaction: "eyes", maybeBy: Option.some("jive-acme") }],
        },
        {
          id: "902",
          maybeAuthor: Option.none(),
          body: "gone",
          createdAt: 2,
          updatedAt: 3,
          url: "https://github.com/acme/skills/pull/12#issuecomment-902",
          byConnection: false,
          maybeKey: Option.none(),
          reactions: [{ reaction: "+1", maybeBy: Option.none() }],
        },
      ],
    }),
  );
  expect(await run(() => answering(Option.none(), { status: "missing" }).pullRequestConversation(99))).toEqual(Result.succeed({ status: "missing" }));
});

test("rejects a conversation whose reaction no git host has", async () => {
  const unknown = parseAnswer(
    `{"status":"found","pullRequest":{"number":12,"title":"t","body":null,"state":"open","url":"u"},"account":{"login":"a"},"comments":[{"id":"1","author":"a","body":"b","createdAt":1,"updatedAt":1,"url":"u","byConnection":false,"key":null,"reactions":[{"reaction":"party","by":"a"}]}]}`,
  );
  const result = await run(() => answering(Option.none(), unknown).pullRequestConversation(12));
  expect(Result.isFailure(result) && result.failure).toMatchObject({ _tag: "InvalidGitHostAnswer", operation: "pullRequestConversation" });
});

test.each([
  { name: "posts a new reply", answer: { status: "posted", comment: "903", url: "https://github.com/acme/skills/pull/12#issuecomment-903" } },
  {
    name: "answers the reply already posted under the key",
    answer: { status: "alreadyPosted", comment: "903", url: "https://github.com/acme/skills/pull/12#issuecomment-903" },
  },
  { name: "answers a missing pull request", answer: { status: "missing" } },
])("replies on a pull request under a key: $name", async ({ answer }) => {
  const client = answering(
    Option.some({ resource: "skills", module: "repositories", function: "replyToPullRequest", args: { number: 12, key: "reply:901", body: "🤖: Because." } }),
    answer,
  );
  expect(await run(() => client.replyToPullRequest({ number: 12, key: "reply:901", body: "🤖: Because." }))).toEqual(Result.succeed(answer));
});

test("edits only the connection's own comment, reacts as the connection, and reads an account's role", async () => {
  const edit = answering(
    Option.some({ resource: "skills", module: "repositories", function: "editPullRequestComment", args: { comment: "903", body: "🤖: Done in" } }),
    { status: "notOwn" },
  );
  expect(await run(() => edit.editPullRequestComment({ comment: "903", body: "🤖: Done in" }))).toEqual(Result.succeed({ status: "notOwn" }));
  const react = answering(
    Option.some({ resource: "skills", module: "repositories", function: "reactToPullRequestComment", args: { comment: "901", reaction: "eyes", on: false } }),
    { status: "reacted" },
  );
  expect(await run(() => react.reactToPullRequestComment({ comment: "901", reaction: "eyes", on: false }))).toEqual(Result.succeed({ status: "reacted" }));
  const role = answering(Option.some({ resource: "skills", module: "repositories", function: "accountPermission", args: { login: "ana" } }), {
    status: "found",
    role: "write",
  });
  expect(await run(() => role.accountPermission("ana"))).toEqual(Result.succeed({ status: "found", role: "write" }));
  const result = await run(() => answering(Option.none(), { status: "found", role: "maintain" }).accountPermission("ana"));
  expect(Result.isFailure(result) && result.failure).toMatchObject({ _tag: "InvalidGitHostAnswer", operation: "accountPermission" });
});

/** Whether a connector's answer, as JSON carries it, is one the provider's validator accepts: the connector's side of the contract. */
const accepts = (validator: SerializedValidator, value: unknown): boolean => {
  switch (validator.type) {
    case "null":
      return Predicate.isNull(value);
    case "string":
      return Predicate.isString(value);
    case "number":
      return Predicate.isNumber(value);
    case "boolean":
      return Predicate.isBoolean(value);
    case "literal":
      return Option.match(Option.fromNullOr(validator.value), { onNone: () => Predicate.isNull(value), onSome: (literal) => value === literal });
    case "array":
      return Array.isArray(value) && value.every((element) => accepts(validator.value, element));
    case "union":
      return validator.value.some((member) => accepts(member, value));
    case "object":
      return (
        Predicate.isObject(value) &&
        Object.entries(validator.value).every(([key, field]) => key in value || field.optional) &&
        Object.entries(value).every(([key, element]) =>
          Option.match(Option.fromUndefinedOr(validator.value[key]), { onNone: () => false, onSome: (field) => accepts(field.fieldType, element) }),
        )
      );
    case "bigint":
    case "commitTs":
    case "bytes":
    case "any":
    case "id":
    case "record":
    case "function":
      return false;
  }
};
const answerOf = (operation: "ciArtifacts" | "ciArtifactLink" | "compareCommits") =>
  Result.getOrThrow(serializeValidator(gitHost.resourceTypes.repository.operations[operation].returns));
const refusedAnswer = Result.getOrThrow(serializeValidator(refused));

const pipeline = ".ci/pipeline.yml";
const ciRun = { id: "8123456789", url: "https://ci.example.com/acme/skills/runs/8123456789" };
const ciRunJson = JSON.stringify(ciRun);
const mergeBase = "0d1b2a3c4e5f60718293a4b5c6d7e8f901234567";

const ciArtifactsOutcomes = [
  {
    name: "a finished run with an artifact that expires, one with no date, and one the host no longer holds",
    json: `{"status":"finished","run":${ciRunJson},"artifacts":[{"status":"available","id":"901","name":"build-output","sizeBytes":82000000,"expiresAt":1900000000000},{"status":"available","id":"902","name":"manifest","sizeBytes":0,"expiresAt":null},{"status":"expired","id":"903","name":"android-workflows-412x915"}]}`,
    decoded: {
      status: "finished",
      run: ciRun,
      artifacts: [
        { status: "available", id: "901", name: "build-output", sizeBytes: 82_000_000, maybeExpiresAt: Option.some(1900000000000) },
        { status: "available", id: "902", name: "manifest", sizeBytes: 0, maybeExpiresAt: Option.none() },
        { status: "expired", id: "903", name: "android-workflows-412x915" },
      ],
    },
  },
  {
    name: "a finished run that kept nothing",
    json: `{"status":"finished","run":${ciRunJson},"artifacts":[]}`,
    decoded: { status: "finished", run: ciRun, artifacts: [] },
  },
  { name: "a run still running", json: `{"status":"running","run":${ciRunJson}}`, decoded: { status: "running", run: ciRun } },
  { name: "no run for the commit", json: '{"status":"noRun"}', decoded: { status: "noRun" } },
  { name: "a missing repository", json: '{"status":"missing"}', decoded: { status: "missing" } },
] satisfies ReadonlyArray<{ name: string; json: string; decoded: CiArtifactsAnswer }>;

test.each(ciArtifactsOutcomes)("reads a pipeline's artifacts for a commit: $name", async ({ json, decoded }) => {
  const answer = parseAnswer(json);
  expect(accepts(answerOf("ciArtifacts"), answer)).toBe(true);
  const unpinned = answering(Option.some({ resource: "skills", module: "repositories", function: "ciArtifacts", args: { commit: head, pipeline } }), answer);
  expect(await run(() => unpinned.ciArtifacts({ commit: head, pipeline }, Option.none()))).toEqual(Result.succeed(decoded));
  const pinned = answering(Option.some({ resource: "skills", module: "repositories", function: "ciArtifacts", args: { commit: head, pipeline, pin } }), answer);
  expect(await run(() => pinned.ciArtifacts({ commit: head, pipeline }, Option.some(pin)))).toEqual(Result.succeed(decoded));
});

const ciArtifactLinkOutcomes = [
  {
    name: "an address that expires",
    json: '{"status":"issued","url":"https://downloads.ci.example.com/artifacts/901.zip?sig=s","expiresAt":1900000060000}',
    decoded: { status: "issued", url: "https://downloads.ci.example.com/artifacts/901.zip?sig=s", maybeExpiresAt: Option.some(1900000060000) },
  },
  {
    name: "an address with no end",
    json: '{"status":"issued","url":"https://downloads.ci.example.com/artifacts/901.zip","expiresAt":null}',
    decoded: { status: "issued", url: "https://downloads.ci.example.com/artifacts/901.zip", maybeExpiresAt: Option.none() },
  },
  { name: "an artifact the host no longer holds", json: '{"status":"expired"}', decoded: { status: "expired" } },
  { name: "an artifact the run or the repository doesn't have, or a missing repository", json: '{"status":"missing"}', decoded: { status: "missing" } },
] satisfies ReadonlyArray<{ name: string; json: string; decoded: CiArtifactLinkAnswer }>;

test.each(ciArtifactLinkOutcomes)("asks for an artifact's download address: $name", async ({ json, decoded }) => {
  const answer = parseAnswer(json);
  expect(accepts(answerOf("ciArtifactLink"), answer)).toBe(true);
  const unpinned = answering(
    Option.some({ resource: "skills", module: "repositories", function: "ciArtifactLink", args: { run: ciRun.id, artifact: "901" } }),
    answer,
  );
  expect(await run(() => unpinned.ciArtifactLink({ run: ciRun.id, artifact: "901" }, Option.none()))).toEqual(Result.succeed(decoded));
  const pinned = answering(
    Option.some({ resource: "skills", module: "repositories", function: "ciArtifactLink", args: { run: ciRun.id, artifact: "901", pin } }),
    answer,
  );
  expect(await run(() => pinned.ciArtifactLink({ run: ciRun.id, artifact: "901" }, Option.some(pin)))).toEqual(Result.succeed(decoded));
});

const compareCommitsOutcomes = [
  { name: "the same commit", answer: { status: "identical" } },
  { name: "a head ahead of its base", answer: { status: "ahead", aheadBy: 3 } },
  { name: "a head behind its base", answer: { status: "behind", behindBy: 2 } },
  { name: "histories that diverged", answer: { status: "diverged", mergeBase, aheadBy: 5, behindBy: 1 } },
  { name: "histories with no common commit", answer: { status: "unrelated" } },
  { name: "a commit the host no longer has after a force push", answer: { status: "commitMissing" } },
  { name: "a missing repository", answer: { status: "missing" } },
] satisfies ReadonlyArray<{ name: string; answer: CompareCommitsAnswer }>;

test.each(compareCommitsOutcomes)("compares two commits: $name", async ({ answer }) => {
  expect(accepts(answerOf("compareCommits"), answer)).toBe(true);
  const unpinned = answering(Option.some({ resource: "skills", module: "repositories", function: "compareCommits", args: { base: mergeBase, head } }), answer);
  expect(await run(() => unpinned.compareCommits({ base: mergeBase, head }, Option.none()))).toEqual(Result.succeed(answer));
  const pinned = answering(
    Option.some({ resource: "skills", module: "repositories", function: "compareCommits", args: { base: mergeBase, head, pin } }),
    answer,
  );
  expect(await run(() => pinned.compareCommits({ base: mergeBase, head }, Option.some(pin)))).toEqual(Result.succeed(answer));
});

test("answers a refusal of each CI and history read as the connector gave it", async () => {
  const refusal = { status: "refused", reason: 'repository:1234 has no grant of "read" on the repository "acme/skills"' } as const;
  expect(accepts(refusedAnswer, refusal)).toBe(true);
  const client = answering(Option.none(), refusal);
  expect(await run(() => client.ciArtifacts({ commit: head, pipeline }, Option.none()))).toEqual(Result.succeed(refusal));
  expect(await run(() => client.ciArtifactLink({ run: ciRun.id, artifact: "901" }, Option.none()))).toEqual(Result.succeed(refusal));
  expect(await run(() => client.compareCommits({ base: mergeBase, head }, Option.none()))).toEqual(Result.succeed(refusal));
});

const available = { status: "available", id: "901", name: "build-output", sizeBytes: 1, expiresAt: 1900000000000 };
const finished = (artifacts: ReadonlyArray<unknown>) => ({ status: "finished", run: ciRun, artifacts });

test.each([
  { name: "an artifact of negative size", operation: "ciArtifacts", answer: finished([{ ...available, sizeBytes: -1 }]) },
  { name: "an artifact of a fractional size", operation: "ciArtifacts", answer: finished([{ ...available, sizeBytes: 1.5 }]) },
  { name: "an available artifact without its size", operation: "ciArtifacts", answer: finished([{ status: "available", id: "901", name: "b", expiresAt: 1 }]) },
  { name: "an artifact in a state no host has", operation: "ciArtifacts", answer: finished([{ ...available, status: "deleted" }]) },
  { name: "a finished run without its run", operation: "ciArtifacts", answer: { status: "finished", artifacts: [] } },
  { name: "a run state in the host's own words", operation: "ciArtifacts", answer: { status: "in_progress", run: ciRun } },
  { name: "an address that isn't https", operation: "ciArtifactLink", answer: { status: "issued", url: "http://ci.example.com/901.zip", expiresAt: 1 } },
  { name: "an address without its expiry", operation: "ciArtifactLink", answer: { status: "issued", url: "https://downloads.ci.example.com/901.zip" } },
  { name: "a head ahead by no commit", operation: "compareCommits", answer: { status: "ahead", aheadBy: 0 } },
  { name: "a divergence without its common commit", operation: "compareCommits", answer: { status: "diverged", aheadBy: 1, behindBy: 1 } },
  { name: "a relation in the host's own words", operation: "compareCommits", answer: { status: "diverged_from", aheadBy: 1 } },
])("rejects $name", async ({ operation, answer }) => {
  const client = answering(Option.none(), answer);
  const calls: Readonly<Record<string, () => Effect.Effect<Result.Result<unknown, unknown>>>> = {
    ciArtifacts: () => Effect.result(Effect.gen(() => client.ciArtifacts({ commit: head, pipeline }, Option.none()))),
    ciArtifactLink: () => Effect.result(Effect.gen(() => client.ciArtifactLink({ run: ciRun.id, artifact: "901" }, Option.none()))),
    compareCommits: () => Effect.result(Effect.gen(() => client.compareCommits({ base: mergeBase, head }, Option.none()))),
  };
  const result = await Effect.runPromise(Option.getOrThrow(Option.fromUndefinedOr(calls[operation]))());
  expect(Result.isFailure(result) && result.failure).toMatchObject({ _tag: "InvalidGitHostAnswer", operation });
});
