import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
const eligibilityStart = workflow.indexOf("  release_eligibility:");
const packageStart = workflow.indexOf("  package_npm:");
const publishStart = workflow.indexOf("  publish_npm:");
const eligibilityJob = workflow.slice(eligibilityStart, packageStart);
const packageJob = workflow.slice(packageStart, publishStart);
const publishJob = workflow.slice(publishStart);

describe("npm publishing workflow", () => {
  it("Given a branch run When packaging Then the complete CI matrix and merged PR are required", () => {
    expect(eligibilityStart).toBeGreaterThan(0);
    expect(packageStart).toBeGreaterThan(0);
    expect(eligibilityJob).toContain("needs: ci");
    expect(eligibilityJob).toContain("github.event_name == 'push'");
    expect(eligibilityJob).toContain("pulls?state=closed&base=${GITHUB_REF_NAME}");
    expect(eligibilityJob).toContain('.merge_commit_sha == \\"${GITHUB_SHA}\\"');
    expect(eligibilityJob).not.toContain("commits/${GITHUB_SHA}/pulls");
    expect(packageJob).toContain("needs: release_eligibility");
    expect(packageJob).toContain("outputs.eligible == 'true'");
    expect(packageJob).toContain("node scripts/npm-release-version.mjs");
    expect(packageJob).toContain("pnpm install --frozen-lockfile --ignore-scripts");
    expect(packageJob).toContain("include-hidden-files: true");
    expect(packageJob).not.toContain("cache: 'pnpm'");
  });

  it("Given a publication that waits for approval When the next merge arrives Then its run doesn't wait", () => {
    expect(workflow).toContain(
      "group: ci-${{ github.workflow }}-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}"
    );
  });

  it("Given a newer merge When an older publication gets its turn Then it stops right before npm publish", () => {
    const [preflight = "", publishStep = ""] = publishJob.split("id: publish\n");
    expect(preflight).toContain('if [ "$remote_sha" != "$GITHUB_SHA" ]');
    expect(publishStep).toMatch(
      /timeout-minutes: 5\n.+"\$remote_sha" != "\$GITHUB_SHA".+exit 0\n\s+fi\n.+npm publish /s
    );
    expect(publishStep).toContain("steps.publish.outputs.superseded != 'true'");
  });

  it("Given the publish job When requesting npm access Then OIDC is isolated to the exact tarball", () => {
    expect(publishStart).toBeGreaterThan(packageStart);
    expect(packageJob).not.toContain("id-token: write");
    expect(publishJob).toContain("needs: package_npm");
    expect(publishJob).toContain("environment: npm-publish");
    expect(publishJob).toContain("id-token: write");
    expect(publishJob).toContain('npm publish ".release/${TARBALL}"');
    expect(publishJob).toContain("dist.integrity");
    expect(publishJob).toContain("dist.attestations.url");
    expect(workflow).not.toContain("secrets.NPM_TOKEN");
    expect(workflow).not.toMatch(/uses: (actions|pnpm)\/[\w-]+@v\d/);
  });
});
