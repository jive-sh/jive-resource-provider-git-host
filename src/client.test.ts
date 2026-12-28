import { expect, test } from "bun:test";
import { Effect, Option, Result, Schema } from "effect";
import { commitSourceArguments, gitHostClient } from "./index";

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

test("reads the bound repository without naming it, and answers its immutable ids", async () => {
  const resource = {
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
  const client = answering(Option.some({ resource: "skills", module: "repositories", function: "get", args: {} }), { status: "found", resource });
  expect(await run(() => client.get())).toEqual(Result.succeed({ status: "found", resource }));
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
