import { expect, test } from "bun:test";
import { Effect, Option, Redacted, Result, Schema } from "effect";
import { commitSourceArguments, gitHostClient, gitHostOrganizationClient, gitHostPullRequestClient } from "./index";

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
