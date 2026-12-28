/** The public surface of this resource provider: the git-host provider, and the contract its connectors implement. */
export { gitHost, type GitHostComponentApi, type GitHostPipelineIdentity } from "./internal/public/git-host";
export {
  commitSourceArguments,
  gitHostClient,
  InvalidGitHostAnswer,
  type ArchiveLinkAnswer,
  type CommitSourceAnswer,
  type CommitSourceInput,
  type DefaultBranchHeadAnswer,
  type GetRepositoryAnswer,
  type Refused,
  type RepositoryPin,
  type ResourceCalls,
} from "./internal/public/client";
