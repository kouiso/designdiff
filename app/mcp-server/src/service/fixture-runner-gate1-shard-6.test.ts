import { beforeEach, describe, it } from "vitest";

import {
  FIXTURE_TEST_TIMEOUT_MS,
  gate1CasesForShard,
  resetFixtureRunnerModules,
  runFixture,
} from "../../test-support/fixture-runner.js";

describe("golden fixture runner Gate1 shard 6", () => {
  beforeEach(resetFixtureRunnerModules);

  it.each(gate1CasesForShard(5))(
    "%s %s の verdict が期待どおりであること: %s (designdiff#243)",
    async (pairId, variantName) => {
      await runFixture(pairId, 1, variantName);
    },
    FIXTURE_TEST_TIMEOUT_MS,
  );
});
